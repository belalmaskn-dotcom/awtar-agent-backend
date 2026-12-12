// db.js — الاتصال بقاعدة البيانات (Postgres) وإنشاء الجداول
const { Pool } = require('pg');
const config = require('./config');

const url = config.DATABASE_URL;
const isLocal = !url || url.includes('localhost') || url.includes('127.0.0.1') || url.includes('sslmode=disable');

const pool = new Pool({
  connectionString: url || undefined,
  ssl: isLocal ? false : { rejectUnauthorized: false },
  max: 10,
});

pool.on('error', (err) => {
  console.error('Postgres pool error:', err.message);
});

async function initDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS properties (
      id SERIAL PRIMARY KEY,
      title TEXT NOT NULL DEFAULT '',
      raw_text TEXT NOT NULL DEFAULT '',
      formatted_text TEXT NOT NULL DEFAULT '',
      broker_name TEXT NOT NULL DEFAULT '',
      broker_phone VARCHAR(30) NOT NULL DEFAULT '',
      purpose VARCHAR(20) NOT NULL DEFAULT '',
      property_type VARCHAR(60) NOT NULL DEFAULT '',
      city VARCHAR(80) NOT NULL DEFAULT '',
      district VARCHAR(120) NOT NULL DEFAULT '',
      price NUMERIC,
      status VARCHAR(20) NOT NULL DEFAULT 'active',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS property_images (
      id SERIAL PRIMARY KEY,
      property_id INT NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
      token VARCHAR(40) NOT NULL UNIQUE,
      mime VARCHAR(40) NOT NULL,
      data BYTEA NOT NULL,
      position INT NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  await pool.query(
    `CREATE INDEX IF NOT EXISTS idx_property_images_property ON property_images(property_id, position);`
  );

  await pool.query(`
    CREATE TABLE IF NOT EXISTS customers (
      phone VARCHAR(30) PRIMARY KEY,
      name TEXT NOT NULL DEFAULT '',
      interest TEXT NOT NULL DEFAULT '',
      first_seen TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      last_seen TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  // إيقاف البوت لعميل معين (الإدارة تتولى الرد)
  await pool.query(`ALTER TABLE customers ADD COLUMN IF NOT EXISTS bot_paused BOOLEAN NOT NULL DEFAULT FALSE;`);
  await pool.query(`ALTER TABLE customers ADD COLUMN IF NOT EXISTS bot_paused_at TIMESTAMPTZ;`);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS conversations (
      id SERIAL PRIMARY KEY,
      customer_phone VARCHAR(30) NOT NULL,
      role VARCHAR(12) NOT NULL,
      content TEXT NOT NULL,
      property_id INT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  await pool.query(
    `CREATE INDEX IF NOT EXISTS idx_conversations_phone ON conversations(customer_phone, id);`
  );
  await pool.query(
    `CREATE INDEX IF NOT EXISTS idx_conversations_created ON conversations(created_at);`
  );

  // آخر مرة كل رقم كلّم البوت (عشان نعرف نقدر نبعتله رسالة عادية ولا قالب)
  await pool.query(`
    CREATE TABLE IF NOT EXISTS inbound_windows (
      phone VARCHAR(30) PRIMARY KEY,
      last_inbound_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  // كل تنبيه اتبعت للمدير (معاينة / سؤال محتاج تدخل)
  await pool.query(`
    CREATE TABLE IF NOT EXISTS manager_alerts (
      id SERIAL PRIMARY KEY,
      kind VARCHAR(20) NOT NULL,
      customer_phone VARCHAR(30) NOT NULL,
      property_id INT,
      property_title TEXT NOT NULL DEFAULT '',
      broker_name TEXT NOT NULL DEFAULT '',
      broker_phone VARCHAR(30) NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '',
      delivered BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  await pool.query(
    `CREATE INDEX IF NOT EXISTS idx_manager_alerts_created ON manager_alerts(created_at);`
  );

  await pool.query(`
    CREATE TABLE IF NOT EXISTS daily_reports (
      report_date DATE PRIMARY KEY,
      full_text TEXT,
      sent_at TIMESTAMPTZ
    );
  `);

  console.log('✅ الجداول جاهزة');
}

module.exports = { pool, initDb };

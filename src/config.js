import 'dotenv/config'

export const DISCORD_TOKEN      = process.env.DISCORD_TOKEN
export const DISCORD_CHANNEL_ID = process.env.DISCORD_CHANNEL_ID
export const DISCORD_DOCUMENTATION_CHANNEL_ID = process.env.DISCORD_DOCUMENTATION_CHANNEL_ID || process.env.DISCORD_CHANNEL_ID
export const TARGET_WA_GROUP_ID = process.env.TARGET_WA_GROUP_ID || ''
export const PAIRING_NUMBER     = process.env.PAIRING_NUMBER || ''
export const USE_PAIRING_CODE   = process.argv.includes('--pairing-code')
export const INTERNAL_API_HOST  = process.env.INTERNAL_API_HOST || '127.0.0.1'
export const INTERNAL_API_PORT  = Number(process.env.INTERNAL_API_PORT || 8787)
export const INTERNAL_API_SECRET = process.env.INTERNAL_API_SECRET || ''

const missing = []
if (!DISCORD_TOKEN)      missing.push('DISCORD_TOKEN')
if (!DISCORD_CHANNEL_ID) missing.push('DISCORD_CHANNEL_ID')

if (missing.length > 0) {
    console.error('\x1b[31m%s\x1b[0m', '[config] Env var berikut belum di-set:')
    missing.forEach(k => console.error(`  - ${k}`))
    console.error('\nIsi file .env kamu. Lihat .env.example untuk contoh.')
    process.exit(1)
}

if (!TARGET_WA_GROUP_ID) {
    console.log('\x1b[33m%s\x1b[0m', '[config] TARGET_WA_GROUP_ID belum diisi → mode finder aktif.')
    console.log('\x1b[33m%s\x1b[0m', '[config] Kirim pesan ke grup WA kamu, lalu lihat log di bawah.\n')
}



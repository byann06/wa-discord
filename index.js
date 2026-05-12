import { discord } from './src/discord/client.js'
import { connectWA } from './src/whatsapp/connect.js'
import { DISCORD_TOKEN } from './src/config.js'
import { startInternalServer, stopInternalServer } from './src/internal/server.js'
import './src/discord/handlers.js'

async function shutdown(signal) {
  console.log(`\n\x1b[33m[bridge] ${signal} diterima, menutup koneksi...\x1b[0m`)
  try {
    await stopInternalServer()
    await discord.destroy()
    console.log('\x1b[32m[bridge] Discord disconnected\x1b[0m')
  } catch (_) { }
  process.exit(0)
}

process.on('SIGINT', () => shutdown('SIGINT'))
process.on('SIGTERM', () => shutdown('SIGTERM'))

discord.on('clientReady', () => {
  console.log('\n' + '\x1b[36m' + '╔' + '═'.repeat(42) + '╗' + '\x1b[0m')
  console.log('\x1b[36m║\x1b[0m' + '\x1b[32m' + '       WA ↔ Discord Bridge v1.0           ' + '\x1b[0m' + '\x1b[36m║\x1b[0m')
  console.log('\x1b[36m' + '╚' + '═'.repeat(42) + '╝' + '\x1b[0m\n')
  console.log('\x1b[32m%s\x1b[0m', `✓ Discord: ${discord.user.tag}`)

  startInternalServer(discord)

  connectWA().catch(err => {
    console.error('\x1b[31m%s\x1b[0m', '✗ Gagal connect WhatsApp: ' + err.message)
  })
})

discord.login(DISCORD_TOKEN)




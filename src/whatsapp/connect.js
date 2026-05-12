import makeWASocket, {
    useMultiFileAuthState,
    DisconnectReason,
    Browsers,
    fetchLatestBaileysVersion,
    makeCacheableSignalKeyStore,
} from '@whiskeysockets/baileys'

import pino from 'pino'
import readline from 'readline'
import { Boom } from '@hapi/boom'
import qrcode from 'qrcode-terminal'

import { USE_PAIRING_CODE, PAIRING_NUMBER } from '../config.js'
import { registerWAHandlers, clearMediaGroupBuffer } from './handlers.js'
import { setWASocket } from '../discord/handlers.js'
import { getOrCreateWebhook } from '../utils/media.js'
import { discord } from '../discord/client.js'

const RECONNECT_BASE_MS = 3_000
const RECONNECT_MAX_MS  = 60_000
let reconnectDelay      = RECONNECT_BASE_MS

const question = text => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
    return new Promise(resolve => rl.question(text, ans => { rl.close(); resolve(ans) }))
}

function printQRBox(qr) {
    console.log('\n' + '\x1b[36m' + '═'.repeat(52) + '\x1b[0m')
    console.log('\x1b[32m%s\x1b[0m', '  QR Code — Scan dengan WhatsApp kamu!')
    console.log('\x1b[36m' + '═'.repeat(52) + '\x1b[0m\n')
    qrcode.generate(qr, { small: true })
    console.log('\n' + '\x1b[36m' + '═'.repeat(52) + '\x1b[0m')
    console.log('\x1b[37m%s\x1b[0m', '  Cara scan:')
    console.log('\x1b[37m%s\x1b[0m', '  1. Buka WhatsApp di HP')
    console.log('\x1b[37m%s\x1b[0m', '  2. Pengaturan → Perangkat Tertaut')
    console.log('\x1b[37m%s\x1b[0m', '  3. Tautkan Perangkat → Scan QR')
    console.log('\x1b[36m' + '═'.repeat(52) + '\x1b[0m')
    console.log('\x1b[33m%s\x1b[0m', '  Atau: node index.js --pairing-code')
    console.log('\x1b[36m' + '═'.repeat(52) + '\x1b[0m\n')
}

function printPairingCodeBox(code) {
    console.log('\n' + '\x1b[36m' + '╔' + '═'.repeat(42) + '╗' + '\x1b[0m')
    console.log('\x1b[36m║\x1b[0m' + '\x1b[32m' + '  Pairing Code WhatsApp:                ' + '\x1b[0m' + '\x1b[36m║\x1b[0m')
    console.log('\x1b[36m║\x1b[0m' + '\x1b[33m  ' + code.padEnd(40) + '\x1b[0m' + '\x1b[36m║\x1b[0m')
    console.log('\x1b[36m' + '╠' + '═'.repeat(42) + '╣' + '\x1b[0m')
    console.log('\x1b[36m║\x1b[0m' + '\x1b[37m' + '  Cara pakai:                           ' + '\x1b[0m' + '\x1b[36m║\x1b[0m')
    console.log('\x1b[36m║\x1b[0m' + '\x1b[37m' + '  1. Buka WhatsApp di HP                ' + '\x1b[0m' + '\x1b[36m║\x1b[0m')
    console.log('\x1b[36m║\x1b[0m' + '\x1b[37m' + '  2. Pengaturan → Perangkat Tertaut     ' + '\x1b[0m' + '\x1b[36m║\x1b[0m')
    console.log('\x1b[36m║\x1b[0m' + '\x1b[37m' + '  3. Tautkan Perangkat → Masukkan kode  ' + '\x1b[0m' + '\x1b[36m║\x1b[0m')
    console.log('\x1b[36m' + '╚' + '═'.repeat(42) + '╝' + '\x1b[0m\n')
}

let cachedVersion = null

async function getWAVersion() {
    if (cachedVersion) return cachedVersion
    console.log('\x1b[33m%s\x1b[0m', '[wa] Cek versi WhatsApp...')
    try {
        const { version } = await fetchLatestBaileysVersion()
        cachedVersion = version
        console.log('\x1b[32m%s\x1b[0m', `[wa] WhatsApp v${version.join('.')}`)
    } catch (_) {
        cachedVersion = [2, 3000, 1015901307]
        console.log('\x1b[33m%s\x1b[0m', '[wa] Pakai versi fallback')
    }
    return cachedVersion
}

export async function connectWA() {
    console.log('\x1b[33m%s\x1b[0m', '[wa] Memuat session...')
    let state, saveCreds
    try {
        const auth = await useMultiFileAuthState('auth_info')
        state      = auth.state
        saveCreds  = auth.saveCreds
        console.log('\x1b[32m%s\x1b[0m', '[wa] Session OK')
    } catch (e) {
        console.error('\x1b[31m%s\x1b[0m', '[wa] Session error: ' + e.message)
        console.error('[wa] Coba: hapus folder auth_info/ lalu restart')
        process.exit(1)
    }

    const version = await getWAVersion()

    const waSocket = makeWASocket({
        version,
        auth: {
            creds: state.creds,
            keys:  makeCacheableSignalKeyStore(state.keys, pino({ level: 'silent' })),
        },
        logger:                         pino({ level: 'silent' }),
        printQRInTerminal:              false,
        browser:                        Browsers.macOS('Desktop'),
        generateHighQualityLinkPreview: true,
        defaultQueryTimeoutMs:          undefined,
        getMessage: async () => ({ conversation: 'hello' }),
    })

    waSocket.ev.on('creds.update', saveCreds)

    if (USE_PAIRING_CODE && !state.creds.registered) {
        let phoneNumber = PAIRING_NUMBER || await question(
            '\x1b[36m[wa] Nomor WA (contoh: 6281234567890): \x1b[0m'
        )
        phoneNumber = phoneNumber.replace(/[^0-9]/g, '')

        if (phoneNumber.length < 10) {
            console.error('\x1b[31m%s\x1b[0m', '[wa] Nomor tidak valid. Format: 62xxx')
            process.exit(0)
        }

        setTimeout(async () => {
            try {
                let code = await waSocket.requestPairingCode(phoneNumber)
                code = code?.match(/.{1,4}/g)?.join('-') || code
                printPairingCodeBox(code)
            } catch (e) {
                console.error('\x1b[31m%s\x1b[0m', '[wa] Gagal minta pairing code: ' + e.message)
            }
        }, 3000)
    }

    waSocket.ev.on('connection.update', ({ connection, lastDisconnect, qr }) => {
        if (qr) printQRBox(qr)

        if (connection === 'close') {
            clearMediaGroupBuffer()

            let reason = 0
            try { reason = new Boom(lastDisconnect?.error)?.output?.statusCode } catch (_) {}

            const FATAL = [
                DisconnectReason.loggedOut,
                DisconnectReason.badSession,
                DisconnectReason.connectionReplaced,
            ]

            if (FATAL.includes(reason)) {
                const reasons = {
                    [DisconnectReason.loggedOut]:          'Logged out. Hapus auth_info/ dan scan ulang.',
                    [DisconnectReason.badSession]:         'Bad session. Hapus auth_info/ dan scan ulang.',
                    [DisconnectReason.connectionReplaced]: 'Sesi digantikan oleh sesi lain.',
                }
                console.log('\x1b[31m%s\x1b[0m', '[wa] ' + (reasons[reason] || 'Fatal error.'))
                process.exit(1)
            }

            console.log('\x1b[33m%s\x1b[0m', `[wa] Koneksi terputus (${reason}). Reconnect dalam ${reconnectDelay / 1000}s...`)
            setTimeout(() => connectWA().catch(e => console.error('[wa] Reconnect gagal:', e.message)), reconnectDelay)
            reconnectDelay = Math.min(reconnectDelay * 2, RECONNECT_MAX_MS)
        }

        if (connection === 'open') {
            reconnectDelay = RECONNECT_BASE_MS
            console.log('\x1b[32m%s\x1b[0m', '[wa] ✓ Terhubung ke WhatsApp!')
            setWASocket(waSocket)
            registerWAHandlers(waSocket)
            getOrCreateWebhook(discord).catch(e => console.error('[wa] Webhook error:', e.message))
        }
    })
}

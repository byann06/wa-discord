import http from 'node:http'
import { DISCORD_DOCUMENTATION_CHANNEL_ID, INTERNAL_API_HOST, INTERNAL_API_PORT, INTERNAL_API_SECRET } from '../config.js'
import { sendToDiscord } from '../utils/media.js'

let server = null

function sendJson(res, statusCode, payload) {
    const body = JSON.stringify(payload)
    res.writeHead(statusCode, {
        'content-type': 'application/json; charset=utf-8',
        'content-length': Buffer.byteLength(body),
    })
    res.end(body)
}

function readJsonBody(req) {
    return new Promise((resolve, reject) => {
        let raw = ''
        req.on('data', chunk => {
            raw += chunk
            if (raw.length > 1024 * 1024) {
                reject(new Error('payload_too_large'))
                req.destroy()
            }
        })
        req.on('end', () => {
            if (!raw.trim()) return resolve({})
            try {
                resolve(JSON.parse(raw))
            } catch {
                reject(new Error('invalid_json'))
            }
        })
        req.on('error', reject)
    })
}

function isAuthorized(req) {
    if (!INTERNAL_API_SECRET) return true
    return req.headers['x-bridge-secret'] === INTERNAL_API_SECRET
}

async function getDocumentationChannel(discord) {
    const channel = await discord.channels.fetch(DISCORD_DOCUMENTATION_CHANNEL_ID).catch(err => {
        console.error('[internal] Gagal fetch channel dokumentasi:', err.message)
        return null
    })

    if (!channel || typeof channel.isTextBased !== 'function' || !channel.isTextBased()) {
        console.error('[internal] Channel dokumentasi bukan teks atau tidak bisa diakses')
        return null
    }

    return channel
}

function buildDocumentationMessage(payload) {
    const folderName = String(payload.folderName || payload.folder || '').trim()
    const driveLink = String(payload.driveLink || payload.link || '').trim()
    const uploadedBy = String(payload.uploadedBy || payload.sender || 'Admin CFC').trim()
    const note = String(payload.note || '').trim()

    if (!folderName || !driveLink) {
        return { error: 'folderName dan driveLink wajib diisi.' }
    }

    const lines = [
        '**Dokumentasi baru CodeFlow Community**',
        '',
        `Folder: ${folderName}`,
        `Uploader: ${uploadedBy}`,
        `Link: ${driveLink}`,
    ]

    if (note) lines.push('', note)
    return { content: lines.join('\n') }
}

async function handleShareDocumentation(req, res, discord) {
    if (!isAuthorized(req)) {
        sendJson(res, 401, { ok: false, error: 'unauthorized' })
        return
    }

    let payload
    try {
        payload = await readJsonBody(req)
    } catch (error) {
        sendJson(res, 400, { ok: false, error: error.message })
        return
    }

    const message = buildDocumentationMessage(payload)
    if (message.error) {
        sendJson(res, 400, { ok: false, error: message.error })
        return
    }

    const channel = await getDocumentationChannel(discord)
    if (!channel) {
        sendJson(res, 503, { ok: false, error: 'discord_channel_unavailable' })
        return
    }

    const sent = await sendToDiscord(channel, message.content, [], null)

    if (!sent) {
        sendJson(res, 500, { ok: false, error: 'discord_send_failed' })
        return
    }

    sendJson(res, 200, { ok: true, messageId: sent.id || null })
}

export function startInternalServer(discord) {
    if (server) return server

    server = http.createServer(async (req, res) => {
        const url = new URL(req.url || '/', `http://${req.headers.host || INTERNAL_API_HOST}`)

        if (req.method === 'GET' && url.pathname === '/health') {
            sendJson(res, 200, { ok: true, service: 'wa-discord-bridge' })
            return
        }

        if (req.method === 'POST' && url.pathname === '/documentation/share') {
            await handleShareDocumentation(req, res, discord)
            return
        }

        sendJson(res, 404, { ok: false, error: 'not_found' })
    })

    server.listen(INTERNAL_API_PORT, INTERNAL_API_HOST, () => {
        console.log(`\x1b[32m[internal] API aktif di http://${INTERNAL_API_HOST}:${INTERNAL_API_PORT}\x1b[0m`)
        if (!INTERNAL_API_SECRET && INTERNAL_API_HOST !== '127.0.0.1') {
            console.log('\x1b[33m[internal] Peringatan: INTERNAL_API_SECRET kosong pada host non-local.\x1b[0m')
        }
    })

    return server
}

export async function stopInternalServer() {
    if (!server) return
    await new Promise(resolve => server.close(resolve))
    server = null
}


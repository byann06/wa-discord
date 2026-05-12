import { WebhookClient } from 'discord.js'
import { DISCORD_CHANNEL_ID } from '../config.js'
import { webhookMessageIds } from '../state.js'

export const MAX_DISCORD_BYTES   = 8 * 1024 * 1024
export const MAX_DISCORD_CHARS   = 2000
const QUEUE_INTERVAL_MS          = 300
const UNKNOWN_WEBHOOK_ERROR_CODE = 10015

let _webhookClient  = null
let _discordClient  = null
let _discordChannel = null

const sendQueue     = []
let   _processing   = false

async function processQueue() {
    if (_processing) return
    _processing = true
    while (sendQueue.length > 0) {
        const { fn, resolve, reject } = sendQueue.shift()
        try { resolve(await fn()) } catch (e) { reject(e) }
        if (sendQueue.length > 0) await new Promise(r => setTimeout(r, QUEUE_INTERVAL_MS))
    }
    _processing = false
}

function enqueue(fn) {
    return new Promise((resolve, reject) => {
        sendQueue.push({ fn, resolve, reject })
        processQueue()
    })
}

export function truncateContent(content, max = MAX_DISCORD_CHARS) {
    if (!content || content.length <= max) return content
    return content.slice(0, max - 3) + '…'
}

export async function getOrCreateWebhook(discord) {
    _discordClient = discord
    if (_webhookClient) return _webhookClient

    try {
        const channel  = await discord.channels.fetch(DISCORD_CHANNEL_ID)
        const webhooks = await channel.fetchWebhooks()
        let wh = webhooks.find(w => w.owner?.id === discord.user?.id)
        if (!wh) wh = await channel.createWebhook({ name: 'WA Bridge' })
        _webhookClient = new WebhookClient({ id: wh.id, token: wh.token })
        console.log('\x1b[32m%s\x1b[0m', '[media] Webhook siap')
    } catch (err) {
        console.error('[media] Gagal buat webhook:', err.message)
    }

    return _webhookClient
}

async function recreateWebhook() {
    _webhookClient = null
    if (_discordClient) {
        console.log('\x1b[33m%s\x1b[0m', '[media] Webhook invalid, membuat ulang...')
        await getOrCreateWebhook(_discordClient)
    }
}

export function inferAttachmentKind(attachment) {
    const ct   = (attachment.contentType || '').toLowerCase()
    const name = (attachment.name || '').toLowerCase()

    if (ct === 'image/gif'  || name.endsWith('.gif'))  return 'gif'
    if (ct === 'image/webp' || name.endsWith('.webp')) return 'sticker'
    if (ct.startsWith('image/') || /\.(png|jpe?g|bmp|tiff|avif)$/i.test(name)) return 'image'
    if (ct.startsWith('video/') || /\.(mp4|mov|mkv|webm)$/i.test(name))        return 'video'
    if (ct.startsWith('audio/') || /\.(mp3|m4a|ogg|opus|wav|flac)$/i.test(name)) return 'audio'
    return 'document'
}

export async function sendToDiscord(channel, content, files = [], senderInfo = null) {
    const safeContent = truncateContent(content || '')

    const send = async () => {
        const payload = {
            content: safeContent,
            allowedMentions: { parse: [] },
        }
        if (files.length > 0) payload.files = files

        if (senderInfo && _webhookClient) {
            payload.username = senderInfo.username
            if (senderInfo.avatarURL) payload.avatarURL = senderInfo.avatarURL

            try {
                const sent = await _webhookClient.send(payload)
                if (sent?.id) webhookMessageIds.set(sent.id, true)
                return sent
            } catch (err) {
                if (err?.code === UNKNOWN_WEBHOOK_ERROR_CODE) {
                    await recreateWebhook()
                    if (_webhookClient) {
                        const retry = await _webhookClient.send(payload)
                        if (retry?.id) webhookMessageIds.set(retry.id, true)
                        return retry
                    }
                }
                throw err
            }
        }

        return await channel.send(payload)
    }

    try {
        return await enqueue(send)
    } catch (err) {
        console.error('[media] Gagal kirim ke Discord:', err.message)
        return null
    }
}

export async function editDiscordMessage(channel, discordMsgId, content) {
    try {
        const payload = { content: truncateContent(content || ''), allowedMentions: { parse: [] } }

        if (webhookMessageIds.has(discordMsgId) && _webhookClient) {
            return await _webhookClient.editMessage(discordMsgId, payload).catch(async err => {
                if (err?.code === UNKNOWN_WEBHOOK_ERROR_CODE) {
                    await recreateWebhook()
                    if (_webhookClient) return _webhookClient.editMessage(discordMsgId, payload)
                }
                throw err
            })
        }

        const msg = await channel.messages.fetch(discordMsgId).catch(() => null)
        if (!msg) return null
        return await msg.edit(payload).catch(err => {
            console.error('[media] Gagal edit pesan Discord:', err.message)
            return null
        })
    } catch (err) {
        console.error('[media] Gagal edit pesan Discord:', err.message)
        return null
    }
}

export async function deleteDiscordMessage(channel, discordMsgId) {
    try {
        if (webhookMessageIds.has(discordMsgId) && _webhookClient) {
            await _webhookClient.deleteMessage(discordMsgId).catch(() => null)
        } else {
            const msg = await channel.messages.fetch(discordMsgId).catch(() => null)
            if (msg) await msg.delete().catch(() => null)
        }
    } catch (_) {}
    webhookMessageIds.delete(discordMsgId)
}

export async function addDiscordReaction(discordMsgId, emoji) {
    try {
        if (!_discordChannel && _discordClient) {
            await getDiscordChannel(_discordClient)
        }
        if (!_discordChannel) return
        const msg = await _discordChannel.messages.fetch(discordMsgId).catch(() => null)
        if (msg) await msg.react(emoji).catch(() => null)
    } catch (_) {}
}

export async function getDiscordChannel(discord) {
    if (_discordChannel) return _discordChannel

    const channel = await discord.channels.fetch(DISCORD_CHANNEL_ID).catch(err => {
        console.error('[media] Gagal fetch channel:', err.message)
        return null
    })

    if (!channel || typeof channel.isTextBased !== 'function' || !channel.isTextBased()) {
        console.error('[media] Channel bukan teks atau tidak bisa diakses')
        return null
    }

    _discordChannel = channel
    return channel
}


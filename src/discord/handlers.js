import { StickerFormatType } from 'discord.js'
import { discord } from './client.js'
import { DISCORD_CHANNEL_ID, TARGET_WA_GROUP_ID } from '../config.js'
import {
    discordToWA,
    waToDiscord,
    waQuoteStore,
    waMessageMeta,
    waContentCache,
    discordContentCache,
    editedMsgCache,
} from '../state.js'
import { discordFmtToWA } from '../utils/formatter.js'
import { inferAttachmentKind, MAX_DISCORD_BYTES, deleteDiscordMessage } from '../utils/media.js'

let _waSocket = null
const typingTimers = new Map()

export function setWASocket(socket) {
    _waSocket = socket
}

function resolveCustomEmoji(content) {
    return String(content || '').replace(/<a?:([^:>]+):\d+>/g, ':$1:')
}

function getStickerURL(sticker) {
    switch (sticker.format) {
        case StickerFormatType.PNG:  return `https://cdn.discordapp.com/stickers/${sticker.id}.png`
        case StickerFormatType.APNG: return `https://cdn.discordapp.com/stickers/${sticker.id}.png`
        case StickerFormatType.GIF:  return `https://media.discordapp.net/stickers/${sticker.id}.gif`
        default:                     return null
    }
}

async function buildQuoteContext(msg) {
    let quotedWAMsg   = null
    let replyQuoteStr = ''

    if (!msg.reference?.messageId) return { quotedWAMsg, replyQuoteStr }

    const waKey = discordToWA.get(msg.reference.messageId)
    if (waKey) {
        quotedWAMsg = waQuoteStore.get(waKey.id) || { key: waKey, message: { conversation: '' } }
    } else {
        const refMsg = await msg.channel.messages.fetch(msg.reference.messageId).catch(() => null)
        if (refMsg) {
            const refAuthor  = refMsg.member?.displayName || refMsg.author?.username || '?'
            const refContent = discordFmtToWA(resolveCustomEmoji(refMsg.content || '[media]'))
            replyQuoteStr    = refContent.split('\n').map(line => `> *${refAuthor}:* ${line}`).join('\n') + '\n'
        }
    }

    return { quotedWAMsg, replyQuoteStr }
}

async function sendAndStore(msgId, sent, senderName = null, content = null) {
    if (sent?.key?.id) {
        discordToWA.set(msgId, sent.key)
        waToDiscord.set(sent.key.id, msgId)
        if (senderName) {
            waMessageMeta.set(sent.key.id, { sender: senderName, type: 'text', label: '' })
            waContentCache.set(sent.key.id, content || '')
        }
    }
}

discord.on('messageCreate', async msg => {
    if (!msg.author?.bot) discordContentCache.set(msg.id, msg.content || '')

    if (msg.author.bot || msg.webhookId)      return
    if (msg.channelId !== DISCORD_CHANNEL_ID) return
    if (!_waSocket || !TARGET_WA_GROUP_ID)    return

    try {
        const username = msg.member?.displayName || msg.author.username
        const prefix   = `[Discord] ${username}`

        const { quotedWAMsg, replyQuoteStr } = await buildQuoteContext(msg)

        if (msg.stickers?.size > 0) {
            for (const sticker of msg.stickers.values()) {
                const url = getStickerURL(sticker)
                if (!url) continue

                const response = await fetch(url)
                const buffer   = Buffer.from(await response.arrayBuffer())
                const isGif    = sticker.format === StickerFormatType.GIF
                const caption  = `${prefix}: [sticker: ${sticker.name}]`
                const sendOptions = {}
                if (quotedWAMsg) sendOptions.quoted = quotedWAMsg

                const payload = isGif
                    ? { video: buffer, gifPlayback: true, caption }
                    : { sticker: buffer }

                const sent = await _waSocket.sendMessage(TARGET_WA_GROUP_ID, payload, sendOptions)
                await sendAndStore(msg.id, sent, username, caption)
            }
            return
        }

        if (msg.poll) {
            const question = msg.poll.question?.text || 'Poll'
            const answers = [...msg.poll.answers.values()]
                .map((answer, index) => `${index + 1}. ${answer.text || '-'}`)
                .join('\n')
            const body = `${prefix}: [poll] ${question}${answers ? `\n${answers}` : ''}`.trim()
            const finalText = replyQuoteStr ? `${replyQuoteStr}${body}` : body
            const sendOptions = {}
            if (quotedWAMsg) sendOptions.quoted = quotedWAMsg

            const sent = await _waSocket.sendMessage(TARGET_WA_GROUP_ID, { text: finalText }, sendOptions)
            await sendAndStore(msg.id, sent, username, finalText)
            return
        }

        if (msg.attachments.size > 0) {
            const attachments = [...msg.attachments.values()]
            let isFirst = true

            for (const attachment of attachments) {
                if (attachment.size > MAX_DISCORD_BYTES) {
                    console.log(`[discord] Skip attachment terlalu besar: ${(attachment.size / 1024 / 1024).toFixed(1)}MB`)
                    isFirst = false
                    continue
                }

                const response = await fetch(attachment.url)
                const buffer   = Buffer.from(await response.arrayBuffer())
                const kind     = inferAttachmentKind(attachment)
                const mimetype = (attachment.contentType || '').split(';')[0].trim() || undefined

                const captionText = (isFirst && msg.content)
                    ? discordFmtToWA(resolveCustomEmoji(msg.content))
                    : ''
                const baseCaption = captionText ? `${prefix}: ${captionText}` : prefix
                const caption     = (isFirst && replyQuoteStr) ? `${replyQuoteStr}${baseCaption}` : baseCaption

                const kindPayload = {
                    gif:      { video: buffer, gifPlayback: true, caption },
                    sticker:  { sticker: buffer },
                    image:    { image: buffer, caption },
                    video:    { video: buffer, caption },
                    audio:    { audio: buffer, mimetype: mimetype || 'audio/ogg', ptt: false, caption },
                    document: {
                        document: buffer,
                        mimetype: mimetype || 'application/octet-stream',
                        fileName: attachment.name || 'file',
                        caption,
                    },
                }

                const sendOptions = {}
                if (isFirst && quotedWAMsg) sendOptions.quoted = quotedWAMsg

                const sent = await _waSocket.sendMessage(TARGET_WA_GROUP_ID, kindPayload[kind], sendOptions)
                await sendAndStore(msg.id, sent, username, caption)

                isFirst = false
            }
            return
        }

        if (!msg.content) return

        const resolved  = resolveCustomEmoji(msg.content)
        const body      = `${prefix}: ${discordFmtToWA(resolved)}`
        const finalText = replyQuoteStr ? `${replyQuoteStr}${body}` : body

        const sendOptions = {}
        if (quotedWAMsg) sendOptions.quoted = quotedWAMsg

        const sent = await _waSocket.sendMessage(TARGET_WA_GROUP_ID, { text: finalText }, sendOptions)
        await sendAndStore(msg.id, sent, username, finalText)
    } catch (err) {
        console.error('[discord] Gagal kirim ke WA:', err.message)
    }
})

discord.on('messageDelete', async msg => {
    const msgId = msg?.id
    if (!msgId || !_waSocket || !TARGET_WA_GROUP_ID) return

    try {
        const waKey = discordToWA.get(msgId)
        if (!waKey) return

        await _waSocket.sendMessage(TARGET_WA_GROUP_ID, { delete: waKey })

        discordToWA.delete(msgId)
        waToDiscord.delete(waKey.id)
        waQuoteStore.delete(waKey.id)
        discordContentCache.delete(msgId)
    } catch (err) {
        console.error('[discord] Gagal mirror delete ke WA:', err.message)
    }
})

discord.on('messageDeleteBulk', async msgs => {
    if (!_waSocket || !TARGET_WA_GROUP_ID) return

    for (const msg of msgs.values()) {
        const msgId = msg?.id
        if (!msgId) continue

        try {
            const waKey = discordToWA.get(msgId)
            if (!waKey) continue

            await _waSocket.sendMessage(TARGET_WA_GROUP_ID, { delete: waKey })

            discordToWA.delete(msgId)
            waToDiscord.delete(waKey.id)
            waQuoteStore.delete(waKey.id)
            discordContentCache.delete(msgId)
        } catch (err) {
            console.error('[discord] Gagal mirror bulk delete ke WA:', err.message)
        }
    }
})

discord.on('messageUpdate', async (oldMsg, newMsg) => {
    if (newMsg.author?.bot || newMsg.webhookId)    return
    if (newMsg.channelId !== DISCORD_CHANNEL_ID)   return
    if (!_waSocket || !TARGET_WA_GROUP_ID)         return

    const resolved    = newMsg.partial ? await newMsg.fetch().catch(() => newMsg) : newMsg
    const newContent  = resolved.content || ''
    const prevContent = discordContentCache.get(resolved.id)

    if (prevContent === newContent) return

    const dedupeKey = `${resolved.id}:${resolved.editedTimestamp || Date.now()}:${newContent}`
    if (editedMsgCache.has(dedupeKey)) return
    editedMsgCache.add(dedupeKey)

    try {
        const waKey = discordToWA.get(resolved.id)
        if (!waKey) { discordContentCache.set(resolved.id, newContent); return }

        const username      = resolved.member?.displayName || resolved.author?.username || 'Unknown'
        const formattedText = newContent ? discordFmtToWA(resolveCustomEmoji(newContent)) : '[dihapus]'

        await _waSocket.sendMessage(TARGET_WA_GROUP_ID, {
            text: `[Discord] ${username} *(diedit)*: ${formattedText}`,
        }, {
            quoted: waQuoteStore.get(waKey.id) || { key: waKey, message: { conversation: '' } },
        })

        discordContentCache.set(resolved.id, newContent)
    } catch (err) {
        console.error('[discord] Gagal kirim edit ke WA:', err.message)
    }
})

discord.on('messageReactionAdd', async (reaction, user) => {
    if (user.bot)                                          return
    if (reaction.message.channelId !== DISCORD_CHANNEL_ID) return
    if (!_waSocket || !TARGET_WA_GROUP_ID)                 return

    try {
        const discordMsgId = reaction.message.id
        const waKey        = discordToWA.get(discordMsgId)
        if (!waKey) return

        const emoji = reaction.emoji.id
            ? null
            : reaction.emoji.name

        if (!emoji) return

        await _waSocket.sendMessage(TARGET_WA_GROUP_ID, {
            react: { text: emoji, key: waKey },
        })
    } catch (err) {
        console.error('[discord] Gagal forward reaction ke WA:', err.message)
    }
})

discord.on('messageReactionRemove', async (reaction, user) => {
    if (user.bot)                                          return
    if (reaction.message.channelId !== DISCORD_CHANNEL_ID) return
    if (!_waSocket || !TARGET_WA_GROUP_ID)                 return

    try {
        const waKey = discordToWA.get(reaction.message.id)
        if (!waKey) return

        const emoji = reaction.emoji.id ? null : reaction.emoji.name
        if (!emoji) return

        await _waSocket.sendMessage(TARGET_WA_GROUP_ID, {
            react: { text: '', key: waKey },
        })
    } catch (err) {
        console.error('[discord] Gagal forward reaction remove ke WA:', err.message)
    }
})

discord.on('typingStart', async typing => {
    const channelId = typing.channel?.id ?? typing.channelId
    if (channelId !== DISCORD_CHANNEL_ID) return
    if (!_waSocket || !TARGET_WA_GROUP_ID) return

    try {
        const userId = typing.user?.id ?? typing.userId
        if (!userId) return

        const member = typing.guild?.members?.cache?.get(userId)
        if (member?.user?.bot) return

        if (typingTimers.has(userId)) clearTimeout(typingTimers.get(userId))

        await _waSocket.presenceSubscribe(TARGET_WA_GROUP_ID)
        await _waSocket.sendPresenceUpdate('composing', TARGET_WA_GROUP_ID)

        typingTimers.set(userId, setTimeout(async () => {
            typingTimers.delete(userId)
            if (typingTimers.size === 0) {
                await _waSocket.sendPresenceUpdate('paused', TARGET_WA_GROUP_ID).catch(() => null)
            }
        }, 5000))
    } catch (err) {
        console.error('[discord] Gagal kirim typing ke WA:', err.message)
    }
})



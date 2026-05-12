import { AttachmentBuilder } from 'discord.js'
import { downloadMediaMessage } from '@whiskeysockets/baileys'
import { discord } from '../discord/client.js'
import { TARGET_WA_GROUP_ID } from '../config.js'
import {
    discordToWA,
    waToDiscord,
    waQuoteStore,
    waMessageMeta,
    waContentCache,
    editedMsgCache,
    avatarCache,
} from '../state.js'
import { extractWAText, extractContextInfo, extractEditedWAText, unwrapWAMessage } from '../utils/waParser.js'
import { getWALabel, buildWAContentForDiscord, waFmtToDiscord } from '../utils/formatter.js'
import { getDiscordChannel, sendToDiscord, editDiscordMessage, deleteDiscordMessage, addDiscordReaction, MAX_DISCORD_BYTES } from '../utils/media.js'

const MEDIA_TYPES     = new Set(['imageMessage', 'videoMessage', 'stickerMessage', 'audioMessage', 'documentMessage'])
const GROUPABLE_TYPES = new Set(['imageMessage', 'videoMessage'])
const mediaGroupBuffer = new Map()

let _waSocket = null

export function registerWAHandlers(waSocket) {
    _waSocket = waSocket
    waSocket.ev.on('messages.upsert',  ({ messages }) => handleIncoming(messages))
    waSocket.ev.on('messages.update',   updates   => handleEdits(updates))
    waSocket.ev.on('messages.delete',   payload   => handleDeletes(payload))
    waSocket.ev.on('messages.reaction', reactions => handleReactions(reactions))
}

export function clearMediaGroupBuffer() {
    for (const [, group] of mediaGroupBuffer) {
        clearTimeout(group.timer)
    }
    mediaGroupBuffer.clear()
}

function resolveParticipant(key) {
    return key.participantAlt || key.participant || key.remoteJid
}

async function fetchAvatarURL(participant) {
    if (!participant || !_waSocket) return null
    if (avatarCache.has(participant)) return avatarCache.get(participant)

    try {
        const url = await _waSocket.profilePictureUrl(participant, 'image')
        avatarCache.set(participant, url)
        return url
    } catch {
        avatarCache.set(participant, null)
        return null
    }
}

function isDiscordMirrorText(text) {
    const lines = String(text || '').split('\n').map(l => l.trim()).filter(Boolean)
    const firstBodyLine = lines.find(l => !l.startsWith('>'))
    return Boolean(firstBodyLine && firstBodyLine.startsWith('[Discord]'))
}

function normalizeDeleteKeys(payload) {
    if (!payload) return []
    if (Array.isArray(payload)) return payload
    if (Array.isArray(payload.keys)) return payload.keys
    if (payload.key) return [payload.key]
    return []
}

function getMediaFileName(msgType, msg) {
    switch (msgType) {
        case 'imageMessage':    return 'image.jpg'
        case 'stickerMessage':  return 'sticker.webp'
        case 'videoMessage':    return msg.message?.videoMessage?.gifPlayback ? 'anim.gif' : 'video.mp4'
        case 'audioMessage':    return msg.message?.audioMessage?.ptt ? 'voice.ogg' : 'audio.ogg'
        case 'documentMessage': return msg.message?.documentMessage?.fileName || 'file'
        default:                return 'file'
    }
}

function getWAFileSize(msgType, msg) {
    const m = msg.message
    switch (msgType) {
        case 'imageMessage':    return m?.imageMessage?.fileLength
        case 'videoMessage':    return m?.videoMessage?.fileLength
        case 'audioMessage':    return m?.audioMessage?.fileLength
        case 'documentMessage': return m?.documentMessage?.fileLength
        case 'stickerMessage':  return m?.stickerMessage?.fileLength
        default:                return null
    }
}

function buildQuotedBlock(contextInfo) {
    if (!contextInfo) return ''

    const quotedWAId = contextInfo.stanzaId
    if (quotedWAId && waContentCache.has(quotedWAId)) {
        const meta    = waMessageMeta.get(quotedWAId) || {}
        const cached  = waContentCache.get(quotedWAId) || ''
        const snippet = waFmtToDiscord(
            cached
                .replace(/^(\[WA\]|\[Discord\])\s+[^:]+:\s*/i, '')
                .replace(/^>\s.+\n/gm, '')
                .trim()
                .split('\n')[0]
        )
        return `> **${meta.sender || 'Unknown'}:** ${snippet || '[media]'}`
    }

    if (contextInfo.quotedMessage) {
        const quotedText   = extractWAText({ message: contextInfo.quotedMessage })
        const rawJid       = contextInfo.participantAlt || contextInfo.participant || ''
        const quotedSender = rawJid.split('@')[0] || 'Unknown'
        if (quotedText) {
            return quotedText
                .split('\n')
                .map(line => `> **${quotedSender}:** ${waFmtToDiscord(line)}`)
                .join('\n')
        }
    }

    return ''
}

async function handleIncoming(messages) {
    const channel = await getDiscordChannel(discord)
    if (!channel) return

    for (const msg of messages) {
        try {
            await processMessage(msg, channel)
        } catch (err) {
            console.error('[wa] Gagal proses pesan:', err.message)
        }
    }
}

async function processMessage(msg, channel) {
    const m = unwrapWAMessage(msg.message)
    if (!m) return

    if (m.protocolMessage) {
        const proto    = m.protocolMessage
        const isDelete = proto.type === 5 || proto.type === 'MESSAGE_DELETE'
        if (isDelete && msg.key.remoteJid === TARGET_WA_GROUP_ID) {
            await processDeletedKey(proto.key, msg.key.remoteJid, channel)
        }
        return
    }

    const from = msg.key.remoteJid
    if (!from) return
    if (msg.key.fromMe) return

    if (!TARGET_WA_GROUP_ID && from.endsWith('@g.us')) {
        console.log('\x1b[33m%s\x1b[0m', `[finder] ${from}  ←  kirim ke grup ini lalu isi .env`)
        return
    }

    if (from !== TARGET_WA_GROUP_ID) return

    const sender      = msg.pushName || 'Unknown'
    const participant = resolveParticipant(msg.key)
    const msgType     = Object.keys(m)[0]
    const text        = extractWAText(msg)

    if (isDiscordMirrorText(text)) return

    if (msgType === 'reactionMessage') {
        const reaction   = m.reactionMessage
        const targetId   = reaction?.key?.id
        const emoji      = reaction?.text || ''
        if (targetId && emoji) {
            const discordMsgId = waToDiscord.get(targetId)
            if (discordMsgId) await addDiscordReaction(discordMsgId, emoji)
        }
        return
    }

    if (GROUPABLE_TYPES.has(msgType)) {
        bufferMediaGroup(sender, participant, msg, channel)
        return
    }

    const avatarURL = await fetchAvatarURL(participant)
    await sendSingleMessage(msg, m, msgType, sender, text, channel, { username: sender, avatarURL })
}

function bufferMediaGroup(sender, participant, msg, channel) {
    const key = `${msg.key.remoteJid}:${participant}`

    if (!mediaGroupBuffer.has(key)) {
        mediaGroupBuffer.set(key, { messages: [], sender, participant, timer: null })
    }

    const group = mediaGroupBuffer.get(key)
    group.messages.push(msg)

    clearTimeout(group.timer)
    group.timer = setTimeout(() => flushMediaGroup(key, channel), 1000)
}

async function flushMediaGroup(key, channel) {
    const group = mediaGroupBuffer.get(key)
    if (!group) return
    mediaGroupBuffer.delete(key)

    const { messages, sender, participant } = group
    if (!messages.length) return

    if (messages.length === 1) {
        const msg     = messages[0]
        const m       = unwrapWAMessage(msg.message)
        const msgType = Object.keys(m)[0]
        const text    = extractWAText(msg)
        const avatarURL = await fetchAvatarURL(participant)
        await sendSingleMessage(msg, m, msgType, sender, text, channel, { username: sender, avatarURL })
        return
    }

    const avatarURL   = await fetchAvatarURL(participant)
    const caption     = messages.map(m => extractWAText(m)).find(Boolean) || ''
    const contextInfo = extractContextInfo(messages[0])
    const quotedBlock = buildQuotedBlock(contextInfo)

    const files = []
    for (const msg of messages) {
        const msgM    = unwrapWAMessage(msg.message)
        const msgType = Object.keys(msgM)[0]
        const fileSize = Number(getWAFileSize(msgType, msg) || 0)

        if (fileSize > MAX_DISCORD_BYTES) {
            console.log(`[wa] Skip media group item: terlalu besar (${(fileSize / 1024 / 1024).toFixed(1)}MB)`)
            continue
        }

        try {
            const buf = await downloadMediaMessage(msg, 'buffer', {})
            files.push(new AttachmentBuilder(buf, { name: getMediaFileName(msgType, msg) }))
        } catch (err) {
            console.error('[wa] Gagal download media group item:', err.message)
        }
    }

    if (!files.length) return

    const body    = caption ? waFmtToDiscord(caption) : ''
    const content = quotedBlock ? `${quotedBlock}\n${body}` : body
    const sentMsg = await sendToDiscord(channel, content, files, { username: sender, avatarURL })

    if (sentMsg?.id) {
        for (const msg of messages) {
            const msgM    = unwrapWAMessage(msg.message)
            const msgType = Object.keys(msgM)[0]
            waToDiscord.set(msg.key.id, sentMsg.id)
            discordToWA.set(sentMsg.id, msg.key)
            waQuoteStore.set(msg.key.id, msg)
            waMessageMeta.set(msg.key.id, { sender, type: msgType, label: '' })
            waContentCache.set(msg.key.id, content)
        }
    }
}

async function sendSingleMessage(msg, m, msgType, sender, text, channel, senderInfo) {
    const contextInfo = extractContextInfo(msg)
    const quotedBlock = buildQuotedBlock(contextInfo)

    let content = buildWAContentForDiscord(sender, msgType, msg, text, quotedBlock)
    let sentMsg = null

    if (MEDIA_TYPES.has(msgType)) {
        const fileSize = Number(getWAFileSize(msgType, msg) || 0)
        if (fileSize > MAX_DISCORD_BYTES) {
            const label   = getWALabel(msgType, msg)
            const sizeMB  = (fileSize / 1024 / 1024).toFixed(1)
            content       = buildWAContentForDiscord(sender, msgType, msg, text, quotedBlock)
                + ` _(file terlalu besar: ${sizeMB}MB)_`
            sentMsg = await sendToDiscord(channel, content, [], senderInfo)
        } else {
            const buf = await downloadMediaMessage(msg, 'buffer', {})
            sentMsg = await sendToDiscord(channel, content,
                [new AttachmentBuilder(buf, { name: getMediaFileName(msgType, msg) })], senderInfo)
        }
    } else if (msgType === 'locationMessage' || msgType === 'contactMessage' || msgType === 'pollCreationMessage' || msgType === 'pollCreationMessageV2' || msgType === 'pollCreationMessageV3') {
        sentMsg = await sendToDiscord(channel, content, [], senderInfo)
    } else if (text) {
        sentMsg = await sendToDiscord(channel, content, [], senderInfo)
    }

    if (sentMsg?.id) {
        waToDiscord.set(msg.key.id, sentMsg.id)
        discordToWA.set(sentMsg.id, msg.key)
        waQuoteStore.set(msg.key.id, msg)
        waMessageMeta.set(msg.key.id, { sender, type: msgType, label: getWALabel(msgType, msg) })
        waContentCache.set(msg.key.id, content)
    }
}

async function handleEdits(updates) {
    const channel = await getDiscordChannel(discord)
    if (!channel) return

    for (const update of updates) {
        try {
            if (update.key?.remoteJid !== TARGET_WA_GROUP_ID) continue

            if (update.update?.messageStubType === 1 || update.update?.messageStubType === 'REVOKE') {
                await processDeletedKey(update.key, update.key?.remoteJid, channel)
                continue
            }

            const editedText = extractEditedWAText(update)
            if (!editedText || isDiscordMirrorText(editedText)) continue

            const cacheKey = `${update.key.id}:${editedText}`
            if (editedMsgCache.has(cacheKey)) continue
            editedMsgCache.add(cacheKey)

            const discordMsgId = waToDiscord.get(update.key.id)
            if (!discordMsgId) continue

            const meta          = waMessageMeta.get(update.key.id) || {}
            const formattedText = waFmtToDiscord(editedText)
            const newContent    = meta.label
                ? `${meta.label} ${formattedText}`.trim()
                : formattedText.trim()

            if (waContentCache.get(update.key.id) === newContent) continue

            const edited = await editDiscordMessage(channel, discordMsgId, newContent)
            if (edited) {
                waContentCache.set(update.key.id, newContent)
            }
        } catch (err) {
            console.error('[wa] Gagal proses edit:', err.message)
        }
    }
}

async function handleDeletes(payload) {
    const channel = await getDiscordChannel(discord)
    if (!channel) return

    for (const key of normalizeDeleteKeys(payload)) {
        try {
            await processDeletedKey(key, key?.remoteJid, channel)
        } catch (err) {
            console.error('[wa] Gagal proses delete:', err.message)
        }
    }
}

async function processDeletedKey(key, remoteJid, channel) {
    if (!key?.id) return
    if (remoteJid && remoteJid !== TARGET_WA_GROUP_ID) return

    const discordMsgId = waToDiscord.get(key.id)
    if (!discordMsgId) return

    await deleteDiscordMessage(channel, discordMsgId)

    waToDiscord.delete(key.id)
    discordToWA.delete(discordMsgId)
    waQuoteStore.delete(key.id)
    waMessageMeta.delete(key.id)
    waContentCache.delete(key.id)
}

async function handleReactions(reactions) {
    for (const { key, reaction } of reactions) {
        try {
            if (!key?.id) continue
            const emoji = reaction?.text
            if (!emoji) continue

            const discordMsgId = waToDiscord.get(key.id)
            if (!discordMsgId) continue

            await addDiscordReaction(discordMsgId, emoji)
        } catch (err) {
            console.error('[wa] Gagal forward reaction ke Discord:', err.message)
        }
    }
}



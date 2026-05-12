export function unwrapWAMessage(message) {
    let m = message || {}
    if (m.ephemeralMessage?.message)  m = m.ephemeralMessage.message
    if (m.viewOnceMessage?.message)   m = m.viewOnceMessage.message
    if (m.viewOnceMessageV2?.message) m = m.viewOnceMessageV2.message
    return m
}

export function extractWAText(msg) {
    const m = unwrapWAMessage(msg.message)
    return (
        m?.conversation ||
        m?.extendedTextMessage?.text ||
        m?.imageMessage?.caption ||
        m?.videoMessage?.caption ||
        m?.documentMessage?.caption ||
        m?.audioMessage?.caption ||
        m?.buttonsResponseMessage?.selectedButtonId ||
        m?.templateButtonReplyMessage?.selectedDisplayText ||
        m?.listResponseMessage?.singleSelectReply?.selectedRowId ||
        m?.interactiveResponseMessage?.body?.text ||
        ''
    )
}

export function extractContextInfo(msg) {
    const m = unwrapWAMessage(msg.message)
    return (
        m?.extendedTextMessage?.contextInfo ||
        m?.imageMessage?.contextInfo ||
        m?.videoMessage?.contextInfo ||
        m?.audioMessage?.contextInfo ||
        m?.documentMessage?.contextInfo ||
        m?.stickerMessage?.contextInfo ||
        null
    )
}

export function extractEditedWAText(update) {
    const m = unwrapWAMessage(
        update?.update?.message ||
        update?.update?.protocolMessage?.editedMessage ||
        {}
    )
    return (
        m?.conversation ||
        m?.extendedTextMessage?.text ||
        m?.imageMessage?.caption ||
        m?.videoMessage?.caption ||
        m?.documentMessage?.caption ||
        m?.audioMessage?.caption ||
        ''
    )
}

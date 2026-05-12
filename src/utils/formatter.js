export function discordFmtToWA(text) {
    const input = String(text || '')
    const codeTokens = []
    const fmtTokens  = []

    let out = input
        .replace(/```([\w-]*)\n?([\s\S]*?)```/g, (_, _lang, code) => {
            const token = `\u0000${codeTokens.length}\u0000`
            codeTokens.push(`\`\`\`${code}\`\`\``)
            return token
        })
        .replace(/`([^`]+)`/g, (_, code) => {
            const token = `\u0000${codeTokens.length}\u0000`
            codeTokens.push(`\`\`\`${code}\`\`\``)
            return token
        })

    out = out
        .replace(/\*\*\*(.*?)\*\*\*/gs, (_, inner) => {
            const token = `\u0001${fmtTokens.length}\u0001`
            fmtTokens.push(`*_${inner}_*`)
            return token
        })
        .replace(/\*\*(.*?)\*\*/gs, '*$1*')
        .replace(/__(.*?)__/gs,     '_$1_')
        .replace(/(?<!\*)\*(?!\*)(.*?)(?<!\*)\*(?!\*)/gs, '_$1_')
        .replace(/~~(.*?)~~/gs,     '~$1~')

    return out
        .replace(/\u0001(\d+)\u0001/g, (_, i) => fmtTokens[Number(i)]  || '')
        .replace(/\u0000(\d+)\u0000/g, (_, i) => codeTokens[Number(i)] || '')
}

export function waFmtToDiscord(text) {
    const input = String(text || '')
    const codeTokens = []
    const fmtTokens  = []

    let out = input
        .replace(/```([\s\S]*?)```/g, (_, code) => {
            const token = `\u0000${codeTokens.length}\u0000`
            codeTokens.push(`\`\`\`${code}\`\`\``)
            return token
        })
        .replace(/\*\_([\s\S]*?)_\*/g, (_, inner) => {
            const token = `\u0001${fmtTokens.length}\u0001`
            fmtTokens.push(`***${inner}***`)
            return token
        })
        .replace(/_\*([\s\S]*?)\*_/g, (_, inner) => {
            const token = `\u0001${fmtTokens.length}\u0001`
            fmtTokens.push(`***${inner}***`)
            return token
        })
        .replace(/\*(.*?)\*/gs, '**$1**')
        .replace(/_(.*?)_/gs,   '*$1*')
        .replace(/~(.*?)~/gs,   '~~$1~~')

    return out
        .replace(/\u0001(\d+)\u0001/g, (_, i) => fmtTokens[Number(i)]  || '')
        .replace(/\u0000(\d+)\u0000/g, (_, i) => codeTokens[Number(i)] || '')
}

export function getWALabel(msgType, msg) {
    switch (msgType) {
        case 'imageMessage':        return '[image]'
        case 'videoMessage':        return msg.message?.videoMessage?.gifPlayback ? '[gif]' : '[video]'
        case 'audioMessage':        return msg.message?.audioMessage?.ptt ? '[voice message]' : '[audio]'
        case 'documentMessage': {
            const fn = msg.message?.documentMessage?.fileName
            return fn ? `[document: ${fn}]` : '[document]'
        }
        case 'stickerMessage':      return '[sticker]'
        case 'locationMessage':     return '[location]'
        case 'contactMessage':      return '[contact]'
        case 'pollCreationMessage':
        case 'pollCreationMessageV2':
        case 'pollCreationMessageV3': return '[poll]'
        default:                    return ''
    }
}

export function buildWAContentForDiscord(sender, msgType, msg, text, quotedBlock = '') {
    const label = getWALabel(msgType, msg)
    let body

    if (msgType === 'locationMessage') {
        const loc  = msg.message?.locationMessage || {}
        const link = `https://maps.google.com/?q=${loc.degreesLatitude},${loc.degreesLongitude}`
        body = `[location]${loc.name ? ` ${loc.name} —` : ''} ${link}`.trim()
    } else if (msgType === 'contactMessage') {
        const name = msg.message?.contactMessage?.displayName || 'Contact'
        body = `[contact] ${name}`
    } else if (msgType === 'pollCreationMessage' || msgType === 'pollCreationMessageV2' || msgType === 'pollCreationMessageV3') {
        const poll = msg.message?.pollCreationMessage || msg.message?.pollCreationMessageV2 || msg.message?.pollCreationMessageV3 || {}
        const options = Array.isArray(poll.options)
            ? poll.options.map((o, i) => `${i + 1}. ${o.optionName || o.name || '-'}`).join('\n')
            : ''
        body = `[poll] ${poll.name || poll.title || ''}${options ? `\n${options}` : ''}`.trim()
    } else if (label) {
        const displayText = text ? waFmtToDiscord(text) : ''
        body = `${label}${displayText ? ` ${displayText}` : ''}`.trim()
    } else {
        body = waFmtToDiscord(text)
    }

    return quotedBlock ? `${quotedBlock}\n${body}` : body
}


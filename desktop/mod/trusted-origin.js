"use strict";

function isTrustedDesktopUrl(value) {
    return typeof value === "string" && /^music-application:\/\/desktop(?:[/?#]|$)/.test(value);
}

function isTrustedSender(event) {
    const frame = event?.senderFrame;
    return Boolean(frame && frame === event.sender?.mainFrame && isTrustedDesktopUrl(frame.url));
}

module.exports = { isTrustedDesktopUrl, isTrustedSender };

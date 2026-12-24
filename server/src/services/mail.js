// Transactional email. The only sender today is the Cloudflare Worker's EMAIL binding
// (Email Service, `send_email` in wrangler.jsonc); the Worker passes `send: m => env.EMAIL.send(m)`.
// Without a sender (local Node, tests) messages are kept in `outbox` and logged, never sent.
import { config } from '../config.js';

export function createMailer({ send = null, from = config.mailFrom, log = console } = {}) {
  const outbox = [];
  return {
    enabled: typeof send === 'function',
    outbox,
    /** @param {{to: string, subject: string, text: string, html?: string}} msg */
    async send(msg) {
      const message = { from, to: msg.to, subject: msg.subject, text: msg.text, html: msg.html || textToHtml(msg.text) };
      if (!this.enabled) {
        outbox.push(message);
        if (!config.isProd) log.info?.(`[mail] to ${msg.to}: ${msg.subject}\n${msg.text}`);
        return { messageId: `local-${outbox.length}` };
      }
      return send(message);
    },
  };
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

/** Plain text to a minimal HTML body: paragraphs per blank line, bare URLs linked. */
export function textToHtml(text) {
  const paras = String(text).trim().split(/\n\s*\n/).map(p => {
    const esc = escapeHtml(p).replace(/\n/g, '<br>');
    return '<p>' + esc.replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1">$1</a>') + '</p>';
  });
  return `<!doctype html><html><body style="font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;font-size:16px;line-height:1.5;color:#1b1b1f;max-width:560px;margin:24px auto;padding:0 16px">${paras.join('')}</body></html>`;
}

/** The password-reset message. Exported so tests can check the exact wording. */
export function passwordResetMessage({ to, link, minutes }) {
  return {
    to,
    subject: 'Reset your Squares Pool password',
    text: `Someone asked to reset the password for the Squares Pool account ${to}.

To choose a new password, open this link within ${minutes} minutes:

${link}

If that wasn't you, you can ignore this email. Your password has not changed, and the link only works once.

Squares Pool
https://playsquarespool.com`,
  };
}

/** "Someone asked you for your board link": sent to an organizer from the public Find a board page. */
export function linkRequestMessage({ to, name, contact, message, boardsLink }) {
  const lines = [`${name} asked for the link to your Squares Pool board.`, ''];
  if (contact) lines.push(`How to reach them: ${contact}`);
  if (message) lines.push(`Their note: "${message}"`);
  if (contact || message) lines.push('');
  lines.push('To send it, open your boards, tap Share on the right one and copy the link:', '', boardsLink, '',
    'We never give out your boards or your address: the person only typed in your email, and we told them we would pass the note on if it belongs to an organizer. If you don\'t know them, you can ignore this.', '',
    'Squares Pool', 'https://playsquarespool.com');
  return { to, subject: `${name} is asking for your board link`, text: lines.join('\n') };
}

/** The "confirm your address" message sent at sign-up and from Account. */
export function emailVerificationMessage({ to, link, hours }) {
  return {
    to,
    subject: 'Confirm your email for Squares Pool',
    text: `Thanks for joining Squares Pool. Please confirm that ${to} is your address by opening this link within ${hours} hours:

${link}

Confirming lets you share boards with your group and recover your account if you forget your password.

If you didn't create a Squares Pool account, you can ignore this email.

Squares Pool
https://playsquarespool.com`,
  };
}

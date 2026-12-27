/**
 * Lightweight server-side HTML sanitizer for incoming emails.
 * Strips scripts, iframes, objects, inline event handlers, and javascript: URLs
 * without requiring external DOM dependencies.
 */
export function sanitizeEmailHtml(rawHtml: string): string {
  if (!rawHtml) return ''

  let html = rawHtml
    // Remove dangerous blocks completely
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
    .replace(/<iframe\b[^<]*(?:(?!<\/iframe>)<[^<]*)*<\/iframe>/gi, '')
    .replace(/<object\b[^<]*(?:(?!<\/object>)<[^<]*)*<\/object>/gi, '')
    .replace(/<embed\b[^>]*>/gi, '')
    .replace(/<meta\b[^>]*http-equiv=["']?refresh["']?[^>]*>/gi, '')
    // Strip inline event handlers (onclick=, onload=, onerror=, etc.)
    .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    // Neutralize javascript: / data:text/html URIs in href/src
    .replace(
      /(href|src)\s*=\s*(["'])\s*(?:javascript:|vbscript:|data:text\/html)[^"']*\2/gi,
      '$1=$2#$2'
    )

  // Ensure external links open safely in a new tab
  html = html.replace(
    /<a\b(?![^>]*\btarget=)([^>]*)>/gi,
    '<a target="_blank" rel="noopener noreferrer"$1>'
  )

  return html
}

export function plainTextToHtml(text: string): string {
  if (!text) return ''
  const escaped = text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
  return `<pre style="white-space:pre-wrap;font-family:inherit;margin:0;">${escaped}</pre>`
}

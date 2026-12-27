// Sign-in PIN email. Plain text stays compatible with existing log-transport tests.
// HTML is table-based and inline-styled for common mail clients. Dynamic values are escaped.
// Subject and the opening line of both parts put the unbroken 6-digit code first so
// Android Gmail and iOS Mail can offer a one-tap copy of that code.

const pinLead='Your verification code is '

export function escapeHtml(value){
  return String(value).replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]))
}

export function pinMailSubject(code){
  return String(code??'')+' is your Haven Creek Kitchen sign-in code'
}

export function pinMail(code){
  const raw=String(code??'')
  const safe=escapeHtml(raw)
  const subject=pinMailSubject(raw)
  const opening=pinLead+raw+'.'
  const text=opening+'\nIt expires in 10 minutes and works once. Never share this code. If you did not request it, ignore this email.'
  const html='<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+escapeHtml(subject)+'</title></head>'+
    '<body style="margin:0;padding:0;background:#f5f1e7;color:#123333;">'+
    '<p style="margin:0;padding:16px 24px 0;text-align:center;font-family:system-ui,-apple-system,Segoe UI,sans-serif;font-size:16px;line-height:1.5;color:#123333;">'+escapeHtml(opening)+'</p>'+
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f5f1e7;margin:0;padding:0;">'+
    '<tr><td align="center" style="padding:24px 12px;">'+
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:480px;background:#fffaf1;border:1px solid #e4d8c4;border-radius:16px;">'+
    '<tr><td style="padding:28px 24px 8px;text-align:center;font-family:Georgia,Times,serif;font-size:28px;line-height:1.3;color:#123333;">Haven Creek Farm Kitchen</td></tr>'+
    '<tr><td style="padding:0 24px 16px;text-align:center;font-family:system-ui,-apple-system,Segoe UI,sans-serif;font-size:13px;letter-spacing:.16em;font-weight:650;color:#865632;">FAMILY SIGN-IN</td></tr>'+
    '<tr><td style="padding:0 24px 8px;text-align:center;font-family:system-ui,-apple-system,Segoe UI,sans-serif;font-size:16px;line-height:1.5;color:#123333;">Use this one-time PIN to open your kitchen.</td></tr>'+
    '<tr><td align="center" style="padding:8px 24px 16px;">'+
    '<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="background:#f5f1e7;border:1px solid #cfc7b5;border-radius:12px;">'+
    '<tr><td style="padding:16px 28px;font-family:Consolas,Menlo,Monaco,monospace;font-size:36px;line-height:1.2;letter-spacing:.28em;font-weight:700;color:#123333;text-align:center;">'+safe+'</td></tr>'+
    '</table></td></tr>'+
    '<tr><td style="padding:0 24px 8px;text-align:center;font-family:system-ui,-apple-system,Segoe UI,sans-serif;font-size:16px;line-height:1.5;color:#123333;">This PIN expires in 10 minutes and works once.</td></tr>'+
    '<tr><td style="padding:0 24px 20px;text-align:center;font-family:system-ui,-apple-system,Segoe UI,sans-serif;font-size:16px;line-height:1.5;color:#123333;">Never share this code. If you did not request it, you can ignore this email.</td></tr>'+
    '<tr><td style="padding:16px 24px 24px;text-align:center;border-top:1px solid #e4d8c4;font-family:system-ui,-apple-system,Segoe UI,sans-serif;font-size:13px;line-height:1.5;color:#5c5346;">Haven Creek Farm Kitchen · A sign-in PIN was requested for this address.</td></tr>'+
    '</table></td></tr></table></body></html>'
  return {subject,text,html}
}

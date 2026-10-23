// Language: JavaScript (Node) — SMTP sink: stores every email as JSON for tests to read
import { SMTPServer } from "smtp-server";
import { simpleParser } from "mailparser";
import { mkdirSync, writeFileSync } from "node:fs";
const dir = process.env.MAIL_DIR ?? "/tmp/nts-mail";
mkdirSync(dir, { recursive: true });
new SMTPServer({
  authOptional: true,
  disabledCommands: ["STARTTLS"],
  onData(stream, session, cb) {
    simpleParser(stream).then((m) => {
      const to = m.to?.value?.[0]?.address ?? "unknown";
      writeFileSync(`${dir}/${Date.now()}-${to}.json`, JSON.stringify({ to, subject: m.subject, html: m.html, text: m.text }));
      cb();
    }).catch(cb);
  },
}).listen(Number(process.env.SMTP_PORT ?? 2500), "127.0.0.1", () => console.log("smtp sink listening"));

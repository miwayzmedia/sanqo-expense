// Language: JavaScript (Node)
// TEST DOUBLE for the Anthropic Messages API, used only by the end-to-end suite
// (no API key is available in CI). It checks the request Sanqo Expense sends (model,
// document/image block, JSON-schema output config) and returns a structured
// extraction as the real API would. Production always calls the real service.
import http from "node:http";
import { writeFileSync } from "node:fs";

const out = process.env.MOCK_LOG ?? "/tmp/mock-anthropic-last.json";
http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    let parsed = {};
    try { parsed = JSON.parse(body); } catch { /* ignore */ }
    const content = parsed.messages?.[0]?.content ?? [];
    const kinds = content.map((c) => c.type);
    writeFileSync(out, JSON.stringify({ path: req.url, model: parsed.model, kinds, hasSchema: parsed.output_config?.format?.type === "json_schema", hasKey: Boolean(req.headers["x-api-key"]) }));
    if (req.url !== "/v1/messages" || !parsed.output_config?.format?.schema || !(kinds.includes("image") || kinds.includes("document"))) {
      res.writeHead(400, { "content-type": "application/json" });
      return res.end(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "unexpected request" } }));
    }
    const extraction = {
      document_type: "receipt", supplier_name: "Northern Office Supplies", supplier_address: "1 Test Road, Leeds", supplier_vat_number: "GB232270553",
      document_number: "R-55021", document_date: "2026-10-14", due_date: null, currency: "GBP",
      net_amount: "40.00", vat_rate: "20", vat_amount: "8.00", gross_amount: "48.00",
      payment_method_shown: "card", payment_details_shown: "VISA ****4242",
      line_items: [{ description: "Printer paper and toner", quantity: "1", net_amount: "40.00", vat_amount: "8.00", gross_amount: "48.00" }],
      suggested_category: "Office supplies", uncertain_fields: ["supplier_address"], is_legible: true,
    };
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({
      id: "msg_test", type: "message", role: "assistant", model: parsed.model, stop_reason: "end_turn", stop_sequence: null,
      content: [{ type: "text", text: JSON.stringify(extraction) }],
      usage: { input_tokens: 1000, output_tokens: 200 },
    }));
  });
}).listen(54340, "127.0.0.1", () => console.log("mock anthropic listening"));

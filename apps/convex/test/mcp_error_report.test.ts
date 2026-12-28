import { describe, expect, it } from "vitest";
import { boundReport, filterSecrets, MAX_REPORT_CHARS, serverReport } from "../mcp_error_report";

// What a production server returned on a failure, as it may be stored or shown (issue #435): every part of it, secrets
// removed, size bounded.

const API_KEY = "agent-api-key-123456";

describe("serverReport", () => {
  it("keeps the HTTP status, the retry headers and the whole body", () => {
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32602, message: "bad arguments", data: { issues: [{ path: "/a" }] } } });
    const report = serverReport({ status: 400, statusText: "Bad Request", headers: { "retry-after": "7", "content-type": "application/json" }, body }, []);
    expect(report).toContain("HTTP 400 Bad Request");
    expect(report).toContain("retry-after: 7");
    expect(report).toContain('"code":-32602');
    expect(report).toContain('"data":{"issues":[{"path":"/a"}]}');
  });

  it("keeps a body that is not JSON as it was", () => {
    expect(serverReport({ status: 500, body: "boom: plain text body" }, [])).toBe("HTTP 500\nboom: plain text body");
  });

  it("reads the messages of an event stream, without the framing", () => {
    const body = 'event: message\ndata: {"jsonrpc":"2.0","method":"notifications/message"}\n\nevent: message\ndata: {"jsonrpc":"2.0","id":1,"result":{"isError":true}}\n\n';
    const report = serverReport({ status: 200, headers: { "content-type": "text/event-stream" }, body }, []);
    expect(report).toContain('"result":{"isError":true}');
    expect(report).not.toContain("event: message");
  });
});

describe("secrets", () => {
  it("removes the Agent's API key wherever the server echoes it", () => {
    const body = JSON.stringify({ error: `key ${API_KEY} is not allowed`, nested: [{ seen: `Bearer ${API_KEY}` }] });
    const report = serverReport({ status: 403, body }, [API_KEY]);
    expect(report).not.toContain(API_KEY);
    expect(report).toContain("[redacted]");
  });

  it("removes authorization and cookie headers, echoed as fields or as text", () => {
    const body = JSON.stringify({
      request: { headers: { Authorization: "Basic dXNlcjpwYXNz", cookie: "sid=abc123", "set-cookie": ["a=b1234"], "x-api-key": "zzz999" } },
      log: "Cookie: sid=qqq777\nAuthorization: Bearer other-token-000",
    });
    const report = serverReport({ status: 500, headers: { "set-cookie": "s=topsecretcookie" }, body }, []);
    for (const secret of ["dXNlcjpwYXNz", "abc123", "b1234", "zzz999", "qqq777", "other-token-000", "topsecretcookie"]) expect(report).not.toContain(secret);
  });

  it("removes credentials and signatures in URLs, and keeps the rest of the URL", () => {
    const report = filterSecrets(
      "GET https://user:hunter2@files.example.com/a.mp4?X-Amz-Signature=deadbeef&X-Amz-Credential=AKIA123&id=42&sig=abc%2F1&token=tok-1 failed",
      [],
    );
    for (const secret of ["hunter2", "deadbeef", "AKIA123", "abc%2F1", "tok-1"]) expect(report).not.toContain(secret);
    expect(report).toContain("files.example.com/a.mp4");
    expect(report).toContain("id=42");
  });

  it("removes a secret that is URL-encoded or embedded as JSON text", () => {
    const secret = "k+y/with=chars";
    const report = filterSecrets(`?k=${encodeURIComponent(secret)} {"password":"p4ss","apiKey": "ak-9"}`, [secret]);
    expect(report).not.toContain(encodeURIComponent(secret));
    expect(report).not.toContain("p4ss");
    expect(report).not.toContain("ak-9");
  });

  it("leaves ordinary fields alone", () => {
    const text = '{"errorCategory":"validation","errorCode":"bad","issues":[{"path":"/tokens","problem":"too many"}]}';
    expect(filterSecrets(text, [API_KEY])).toBe(text);
  });
});

describe("size", () => {
  it("cuts an oversized answer and says so", () => {
    const report = serverReport({ status: 500, body: "x".repeat(3 * MAX_REPORT_CHARS) }, []);
    expect(report.length).toBeLessThanOrEqual(MAX_REPORT_CHARS + 100);
    expect(report).toMatch(/\[cut: \d+ characters not kept\]$/);
  });

  it("says the answer is cut when only its beginning was read", () => {
    expect(serverReport({ status: 500, body: "short", truncated: true }, [])).toContain("[cut:");
  });

  it("filters before cutting, so a secret at the limit does not survive in part", () => {
    const report = serverReport({ status: 500, body: "x".repeat(MAX_REPORT_CHARS - 20) + API_KEY + "y".repeat(100) }, [API_KEY]);
    expect(report).not.toContain("agent-api");
  });

  it("leaves a short text as it is", () => {
    expect(boundReport("short")).toBe("short");
  });
});

describe("an HTML page answered instead of an MCP response", () => {
  const page = `<!DOCTYPE html><html><head><meta charSet="utf-8"/><title>OpenGroow Cloud</title></head><body>${"<script>x()</script>".repeat(300)}</body></html>`;

  it("keeps the status, the redirect and the page's title, not its markup", () => {
    const report = serverReport({ status: 307, statusText: "Temporary Redirect", headers: { location: "/login", "content-type": "text/html; charset=utf-8" }, body: page }, []);

    expect(report).toBe(`HTTP 307 Temporary Redirect\nlocation: /login\n[HTML page "OpenGroow Cloud", ${page.length} characters not kept]`);
  });

  it("recognises a page that states no content type and has no title", () => {
    expect(serverReport({ status: 502, body: "<html><body>Bad gateway</body></html>" }, [])).toBe("HTTP 502\n[HTML page, 37 characters not kept]");
  });
});

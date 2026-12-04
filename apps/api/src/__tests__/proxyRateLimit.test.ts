import request from "supertest";
import { afterEach, beforeEach, it, vi } from "vitest";

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv("ORDER_RATE_LIMIT_MAX", "1");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

it("limits requests by client IP behind the configured proxy", async () => {
  vi.stubEnv("TRUST_PROXY_IP", "127.0.0.1");
  const { createApp } = await import("../app.js");
  const client = request(createApp());

  await client.post("/api/public/orders").set("X-Forwarded-For", "192.0.2.10").expect(401);
  await client.post("/api/public/orders").set("X-Forwarded-For", "192.0.2.20").expect(401);
  await client.post("/api/public/orders").set("X-Forwarded-For", "192.0.2.10").expect(429);
});

it.each(["", "127.0.0.2"])(
  "uses the connection IP for a direct request when TRUST_PROXY_IP is %j",
  async (proxyIp) => {
    vi.stubEnv("TRUST_PROXY_IP", proxyIp);
    const { createApp } = await import("../app.js");
    const client = request(createApp());

    await client.post("/api/public/orders").expect(401);
    await client.post("/api/public/orders").set("X-Forwarded-For", "192.0.2.10").expect(429);
  }
);

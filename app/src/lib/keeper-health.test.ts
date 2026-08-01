import { describe, expect, it, vi } from "vitest";
import { KeeperHealthClient } from "./keeper-health.js";

const ready = () => ({ ok: true, json: async () => ({ status: "ok" }) });

describe("KeeperHealthClient", () => {
  it("does nothing when no hosted keeper is configured", async () => {
    const fetcher = vi.fn();
    const client = new KeeperHealthClient(undefined, { fetcher });
    await client.ensureReady();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("retries a sleeping service until health is ready", async () => {
    const fetcher = vi.fn()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(ready());
    const sleep = vi.fn().mockResolvedValue(undefined);
    const client = new KeeperHealthClient("https://keeper.example/healthz", {
      fetcher, sleep, maxAttempts: 2, retryDelayMs: 1,
    });

    await client.ensureReady();

    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledOnce();
  });

  it("shares one cold-start attempt across concurrent actions", async () => {
    let release!: () => void;
    const gate = new Promise<ReturnType<typeof ready>>((resolve) => { release = () => resolve(ready()); });
    const fetcher = vi.fn(() => gate);
    const client = new KeeperHealthClient("https://keeper.example/healthz", { fetcher });

    const first = client.ensureReady();
    const second = client.ensureReady();
    release();
    await Promise.all([first, second]);

    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("fails with a user-facing message after bounded retries", async () => {
    const client = new KeeperHealthClient("https://keeper.example/healthz", {
      fetcher: vi.fn().mockResolvedValue({ ok: false, json: async () => ({ status: "degraded" }) }),
      sleep: vi.fn().mockResolvedValue(undefined), maxAttempts: 2, retryDelayMs: 1,
    });
    await expect(client.ensureReady()).rejects.toThrow("Settlement service is still starting");
  });

  it("wakes immediately and periodically during an active app session", async () => {
    const fetcher = vi.fn().mockResolvedValue(ready());
    let intervalCallback!: () => void;
    const clearInterval = vi.fn();
    const client = new KeeperHealthClient("https://keeper.example/healthz", {
      fetcher,
      setInterval: vi.fn((callback) => { intervalCallback = callback; return 7; }),
      clearInterval,
    });

    const stop = client.start();
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
    await client.ensureReady();
    intervalCallback();
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
    stop();

    expect(clearInterval).toHaveBeenCalledWith(7);
  });
});

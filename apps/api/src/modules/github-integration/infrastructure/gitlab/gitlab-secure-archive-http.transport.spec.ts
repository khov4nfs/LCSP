/* eslint-disable @typescript-eslint/no-unsafe-member-access */
import { describe, expect, it, jest } from "@jest/globals";

import { CredentialLease } from "../../application/security/credential-lease.js";
import { GitLabSecureArchiveHttpTransport } from "./gitlab-secure-archive-http.transport.js";

describe("GitLabSecureArchiveHttpTransport", () => {
  it("requests the numeric project archive with the exact SHA", async () => {
    const sha = "a".repeat(40);
    const fetchMock = jest.fn<typeof fetch>(() =>
      Promise.resolve(
        new Response(Buffer.from("archive"), {
          status: 200,
          headers: { "content-type": "application/octet-stream" },
        }),
      ),
    );
    const lease = new CredentialLease("gitlab-token", {
      internalCredentialId: "credential",
      credentialVersion: 1,
      repositoryFullName: "group/project",
      expiresAt: new Date(Date.now() + 60_000),
    });
    try {
      const result = await new GitLabSecureArchiveHttpTransport(
        { timeoutMs: 5_000, maxArchiveBytes: 1024 },
        fetchMock,
      ).downloadArchive({
        credentialLease: lease,
        repositoryId: "85764096",
        repositoryFullName: "group/project",
        commitSha: sha,
      });
      expect(result.archiveRoot).toBe(`project-${sha}-${sha}`);
      let bytes = 0;
      for await (const chunk of result.stream) bytes += chunk.length;
      expect(bytes).toBeGreaterThan(0);
      expect(fetchMock).toHaveBeenCalledWith(
        `https://gitlab.com/api/v4/projects/85764096/repository/archive.tar.gz?sha=${sha}`,
        expect.objectContaining({
          method: "GET",
          mode: "same-origin",
          redirect: "manual",
          headers: expect.objectContaining({
            "PRIVATE-TOKEN": "gitlab-token",
          }),
        }),
      );
      const requestHeaders = new Headers(fetchMock.mock.calls[0]?.[1]?.headers);
      expect(requestHeaders.has("accept")).toBe(false);
    } finally {
      lease.dispose();
    }
  });

  it("keeps every byte when the consumer attaches after the stream is returned", async () => {
    const sha = "b".repeat(40);
    const chunks = [0, 1, 2, 3].map((index) => Buffer.alloc(16, index));
    const body = new ReadableStream<Uint8Array>({
      async start(controller) {
        for (const chunk of chunks) {
          controller.enqueue(chunk);
          await new Promise((resolve) => setTimeout(resolve, 2));
        }
        controller.close();
      },
    });
    const fetchMock = jest.fn<typeof fetch>(() =>
      Promise.resolve(
        new Response(body, {
          status: 200,
          headers: { "content-type": "application/octet-stream" },
        }),
      ),
    );
    const lease = new CredentialLease("gitlab-token", {
      internalCredentialId: "credential",
      credentialVersion: 1,
      repositoryFullName: "group/project",
      expiresAt: new Date(Date.now() + 60_000),
    });
    try {
      const result = await new GitLabSecureArchiveHttpTransport(
        { timeoutMs: 5_000, maxArchiveBytes: 1024 },
        fetchMock,
      ).downloadArchive({
        credentialLease: lease,
        repositoryId: "85764096",
        repositoryFullName: "group/project",
        commitSha: sha,
      });
      // The API handler awaits cache setup before it consumes the stream.
      await new Promise((resolve) => setTimeout(resolve, 30));
      const received: Buffer[] = [];
      for await (const chunk of result.stream) received.push(chunk as Buffer);
      expect(Buffer.concat(received).equals(Buffer.concat(chunks))).toBe(true);
    } finally {
      lease.dispose();
    }
  });

  it("fails the stream when the archive exceeds the byte limit", async () => {
    const sha = "c".repeat(40);
    const fetchMock = jest.fn<typeof fetch>(() =>
      Promise.resolve(
        new Response(Buffer.alloc(64), {
          status: 200,
          headers: { "content-type": "application/octet-stream" },
        }),
      ),
    );
    const lease = new CredentialLease("gitlab-token", {
      internalCredentialId: "credential",
      credentialVersion: 1,
      repositoryFullName: "group/project",
      expiresAt: new Date(Date.now() + 60_000),
    });
    try {
      const result = await new GitLabSecureArchiveHttpTransport(
        { timeoutMs: 5_000, maxArchiveBytes: 16 },
        fetchMock,
      ).downloadArchive({
        credentialLease: lease,
        repositoryId: "85764096",
        repositoryFullName: "group/project",
        commitSha: sha,
      });
      await expect(
        (async () => {
          for await (const chunk of result.stream) void chunk;
        })(),
      ).rejects.toBeDefined();
    } finally {
      lease.dispose();
    }
  });
});

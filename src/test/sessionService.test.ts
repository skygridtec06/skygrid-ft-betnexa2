import { beforeEach, describe, expect, it, vi } from "vitest";

const { insertMock } = vi.hoisted(() => ({
  insertMock: vi.fn(),
}));

vi.mock("@/services/supabaseClient", () => ({
  default: {
    from: () => ({ insert: insertMock }),
  },
}));

import { sessionService } from "@/services/sessionService";

describe("session creation", () => {
  beforeEach(() => {
    localStorage.clear();
    insertMock.mockReset();
  });

  it("activates a local session without waiting for database persistence", async () => {
    insertMock.mockReturnValue(new Promise(() => {}));

    const session = await sessionService.createSession("new-user-id");

    expect(session).not.toBeNull();
    expect(session?.userId).toBe("new-user-id");
    expect(localStorage.getItem("betnexa_session")).not.toBeNull();
    expect(insertMock).toHaveBeenCalledOnce();
  });
});

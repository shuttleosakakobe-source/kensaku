import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { normalizeRole } from "./roles";
import { DEMO, readSheet } from "./sheets";
import { isStoreId, STORES, USER_MASTER, type Store, type StoreId } from "./stores";

const SESSION = "mente_session";
const LAST_LOGIN = "mente_last_login";
const REMEMBER_SECONDS = 30 * 24 * 60 * 60;
const SHIFT_SECONDS = 12 * 60 * 60;

export type User = { email: string; name: string; role: string; store: Store };

function secret(): string {
  if (DEMO) return "demo-only-not-a-secret";
  const value = process.env.SESSION_SECRET ?? "";
  if (value.length < 32) throw new Error("SESSION_SECRET（32文字以上）が設定されていません。");
  return value;
}

const sign = (body: string) => createHmac("sha256", secret()).update(body).digest("base64url");

function verify(token: string | undefined): { email: string; store: StoreId } | null {
  const [body, mac] = (token ?? "").split(".");
  if (!body || !mac) return null;
  const expected = Buffer.from(sign(body));
  const given = Buffer.from(mac);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  const data = JSON.parse(Buffer.from(body, "base64url").toString());
  return isStoreId(data.store) && data.exp > Date.now() ? data : null;
}

/** ユーザーマスター: A=メール, B=拠点, C=名前, D=パスワード, F=権限 */
async function findUser(
  email: string,
  storeId: StoreId,
  accepts: (row: string[]) => boolean = () => true,
): Promise<User | null> {
  const store = STORES[storeId];
  const at = (r: string[], i: number) => (r[i] ?? "").trim();
  const row = (await readSheet(USER_MASTER))
    .slice(1)
    .find(
      (r) =>
        at(r, 0) !== "" &&
        at(r, 0).toLowerCase() === email.toLowerCase() &&
        at(r, 1) === store.branch &&
        accepts(r),
    );
  return row ? { email: at(row, 0), name: at(row, 2), role: normalizeRole(at(row, 5)), store } : null;
}

export async function login(input: {
  email: string;
  password: string;
  store: StoreId;
  remember: boolean;
}): Promise<boolean> {
  const user = await findUser(
    input.email,
    input.store,
    (r) => (r[3] ?? "").trim() !== "" && (r[3] ?? "").trim() === input.password,
  );
  if (!user) return false;
  const seconds = input.remember ? REMEMBER_SECONDS : SHIFT_SECONDS;
  const body = Buffer.from(
    JSON.stringify({ email: user.email, store: input.store, exp: Date.now() + seconds * 1000 }),
  ).toString("base64url");
  const options = {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
  } as const;
  const jar = await cookies();
  jar.set(SESSION, `${body}.${sign(body)}`, {
    ...options,
    ...(input.remember ? { maxAge: REMEMBER_SECONDS } : {}),
  });
  jar.set(LAST_LOGIN, JSON.stringify({ email: user.email, store: input.store }), {
    ...options,
    maxAge: 365 * 24 * 60 * 60,
  });
  return true;
}

export async function logout(): Promise<void> {
  (await cookies()).delete(SESSION);
}

export async function lastLogin(): Promise<{ email: string; store: StoreId }> {
  try {
    const saved = JSON.parse((await cookies()).get(LAST_LOGIN)?.value ?? "");
    if (typeof saved.email === "string" && isStoreId(saved.store)) return saved;
  } catch {
    // 初めての端末
  }
  return { email: "", store: "kobe" };
}

/** 名前と権限は毎回マスターから取るので、権限の変更や退職はすぐ反映される。 */
export const currentUser = cache(async (): Promise<User | null> => {
  const session = verify((await cookies()).get(SESSION)?.value);
  return session && findUser(session.email, session.store);
});

export async function requireUser(): Promise<User> {
  return (await currentUser()) ?? redirect("/login");
}

import { redirect } from "next/navigation";
import { loginAction } from "@/app/actions";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { currentUser, lastLogin } from "@/lib/auth";
import { DEMO } from "@/lib/sheets";
import { STORES } from "@/lib/stores";

export default async function LoginPage() {
  // マスターが一時的に読めなくても、ログイン画面自体は出す
  if (await currentUser().catch(() => null)) redirect("/");
  const last = await lastLogin();
  return (
    <main className="login">
      <h1>メンテナンス依頼</h1>
      <ActionForm action={loginAction} className="panel" submitOnEnter>
        <fieldset className="store-choice">
          <legend>店舗</legend>
          {Object.values(STORES).map((s) => (
            <label key={s.id}>
              <input type="radio" name="store" value={s.id} defaultChecked={s.id === last.store} />
              <span>{s.branch}</span>
            </label>
          ))}
        </fieldset>
        <label className="field">
          <span>メールアドレス</span>
          <input name="email" type="email" autoComplete="username" defaultValue={last.email} required />
        </label>
        <label className="field">
          <span>パスワード</span>
          <input name="password" type="password" autoComplete="current-password" required />
        </label>
        <label className="check">
          <input type="checkbox" name="remember" />
          この端末で30日間ログインしたままにする
        </label>
        <SubmitButton kind="primary">ログイン</SubmitButton>
      </ActionForm>
      {DEMO && (
        <p className="hint">
          お試し用（架空データ）です。shinsei@／kanri@／gyomu@／admin@example.com、パスワードは demo です。
        </p>
      )}
    </main>
  );
}

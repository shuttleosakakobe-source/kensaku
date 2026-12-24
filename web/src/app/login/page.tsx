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
      {DEMO && (
        <div className="demo-note">
          <p>お試し用の画面です。普段のメールアドレスでは入れません。</p>
          <dl>
            <dt>メールアドレス</dt>
            <dd>
              <ul>
                <li>shinsei@example.com（申請する人）</li>
                <li>kanri@example.com（管理職）</li>
                <li>gyomu@example.com（業務担当）</li>
                <li>admin@example.com（すべて使える人）</li>
              </ul>
            </dd>
            <dt>パスワード</dt>
            <dd>demo</dd>
          </dl>
        </div>
      )}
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
    </main>
  );
}

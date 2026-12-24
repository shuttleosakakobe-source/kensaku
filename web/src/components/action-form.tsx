"use client";

import {
  createContext,
  useCallback,
  useContext,
  useRef,
  useState,
  useTransition,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import type { Result } from "@/app/actions";

const ToastContext = createContext<(message: string) => void>(() => {});

/** 処理が終わると一覧から行ごと消えるので、完了の知らせは画面の外枠側で表示する。 */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const show = useCallback((message: string) => {
    clearTimeout(timer.current);
    setToast(message);
    timer.current = setTimeout(() => setToast(""), 6000);
  }, []);
  return (
    <ToastContext value={show}>
      {children}
      <div className="toast" role="status" data-open={toast !== ""}>
        {toast}
      </div>
    </ToastContext>
  );
}

const PendingContext = createContext(false);

type Props = {
  action: (form: FormData) => Promise<Result>;
  children: ReactNode;
  className?: string;
  /** 転記済みと分かったときにだけ出す選択肢 */
  duplicateChoices?: ReactNode;
  onSuccess?: () => void;
  /** 文字入力中のEnterで送信してよいか（誤送信を防ぐため、通常は不可） */
  submitOnEnter?: boolean;
};

export function ActionForm({
  action,
  children,
  className,
  duplicateChoices,
  onSuccess,
  submitOnEnter,
}: Props) {
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<Result | null>(null);
  const toast = useContext(ToastContext);

  // <form action> を使うと、エラーのときも入力内容が消えてしまうため、自分で送信する
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const submitter = (event.nativeEvent as SubmitEvent).submitter;
    const form = new FormData(event.currentTarget, submitter);
    startTransition(async () => {
      let next: Result;
      try {
        next = await action(form);
      } catch (e) {
        if (e instanceof Error && "digest" in e && String(e.digest).startsWith("NEXT_")) throw e;
        next = { ok: false, message: "通信できませんでした。画面を更新して、反映されているか確かめてください。" };
      }
      setResult(next);
      if (next.ok || next.announce) toast(next.message);
      if (next.ok) onSuccess?.();
    });
  }

  function guardEnter(event: KeyboardEvent<HTMLFormElement>) {
    if (!submitOnEnter && event.key === "Enter" && event.target instanceof HTMLInputElement) {
      event.preventDefault();
    }
  }

  return (
    <PendingContext value={pending}>
      {/* 画面の準備が終わる前に押されても、入力内容がURLに載らないようにpostにする */}
      <form method="post" className={className} onSubmit={submit} onKeyDown={guardEnter} aria-busy={pending}>
        {children}
        {result && !result.ok && !result.announce && (
          <div className="form-error" role="alert">
            <p>{result.message}</p>
            {result.duplicate && <div className="actions">{duplicateChoices}</div>}
          </div>
        )}
      </form>
    </PendingContext>
  );
}

type ButtonProps = {
  children: ReactNode;
  intent?: string;
  kind?: "primary" | "plain" | "danger";
  disabled?: boolean;
  /** 指定すると、1回目のクリックでこの文言に変わり、2回目で実行する */
  confirm?: string;
};

export function SubmitButton({ children, intent, kind = "plain", disabled, confirm }: ButtonProps) {
  const pending = useContext(PendingContext);
  const [armed, setArmed] = useState(false);
  const needsConfirm = confirm !== undefined && !armed;
  return (
    <button
      type="submit"
      name="intent"
      value={intent ?? ""}
      className={`button ${armed ? "danger-solid" : kind}`}
      disabled={pending || disabled}
      onClick={(e) => {
        if (!needsConfirm) return;
        e.preventDefault();
        setArmed(true);
      }}
      onBlur={() => setArmed(false)}
    >
      {pending ? "処理中…" : armed ? confirm : children}
    </button>
  );
}

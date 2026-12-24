"use client";

import { useState } from "react";
import { lookupCustomer, type CustomerInfo } from "@/app/actions";
import type { Field } from "@/lib/modes";

const EMPTY = { cust_code: "", cust_name: "", store_name: "", store_code: "" };
export type CustomerValues = typeof EMPTY;

/** 顧客コードから顧客情報を引いて入力欄に入れる、9種類共通の動き */
export function useCustomer(onFound: (info: CustomerInfo) => string | void) {
  const [code, setCode] = useState("");
  const [values, setValues] = useState(EMPTY);
  const [searching, setSearching] = useState(false);
  const [message, setMessage] = useState("");

  async function search() {
    if (!code.trim()) return setMessage("顧客コードを入力してください。");
    setSearching(true);
    setMessage("");
    try {
      const found = await lookupCustomer(code);
      if (!found) return setMessage("この顧客コードは顧客マスターに見つかりませんでした。");
      const { customer } = found;
      setValues({
        cust_code: customer.code,
        cust_name: customer.name,
        store_name: customer.storeName,
        store_code: customer.storeCode,
      });
      setMessage(onFound(found) ?? "");
    } catch {
      setMessage("顧客情報を読み込めませんでした。少し待ってからもう一度検索してください。");
    } finally {
      setSearching(false);
    }
  }

  return { code, setCode, values, setValues, search, searching, message };
}

export function CustomerSection({
  customer,
  fields,
  userName,
}: {
  customer: ReturnType<typeof useCustomer>;
  fields: Field[];
  userName: string;
}) {
  const { code, setCode, values, setValues, search, searching, message } = customer;
  const input = (key: keyof CustomerValues, span: 2 | 3) => {
    const field = fields.find((f) => f.key === key)!;
    return (
      <label className={`field span-${span}`}>
        <span>{field.label}{field.required && <em>必須</em>}</span>
        <input
          name={key}
          value={values[key]}
          autoComplete="off"
          onChange={(e) => setValues({ ...values, [key]: e.target.value })}
        />
      </label>
    );
  };
  return (
    <>
      <div className="search-row">
        <label className="field">
          <span>顧客コードで検索</span>
          <input
            value={code}
            inputMode="numeric"
            autoComplete="off"
            onChange={(e) => setCode(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && search()}
          />
        </label>
        <button type="button" className="button primary" onClick={search} disabled={searching}>
          {searching ? "検索中…" : "検索"}
        </button>
      </div>
      {message && <p className="hint" role="status">{message}</p>}
      <div className="grid">
        {input("cust_code", 2)}
        {input("cust_name", 2)}
        <label className="field span-2">
          <span>{fields.find((f) => f.key === "applicant")!.label}</span>
          <input name="applicant" defaultValue={userName} autoComplete="off" />
        </label>
        {input("store_name", 3)}
        {input("store_code", 3)}
      </div>
    </>
  );
}

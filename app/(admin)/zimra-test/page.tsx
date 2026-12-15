"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { computeTestInvoice, DEFAULT_HS_CODE, lineVatText, money, type TaxCategory } from "@/lib/zimraTest/calc";

type Party = { name: string; tradeName: string; tin: string; vatNumber: string; address: string; email: string; phone: string };
type Line = { description: string; hsCode: string; quantity: string; unitPrice: string; category: TaxCategory };
type Device = { id: string; name: string; deviceId: number; serialNumber: string; taxPayerName?: string };
type Row = { _id: string; customerRef: string; status: string; total: number; currency: string; createdAt: string; error?: string };

const SUPPLIER: Party = { name: "DRUM CITY PVT LTD", tradeName: "", tin: "2000024428", vatNumber: "220160232", address: "9-69 Steven Drive Msasa Harare", email: "msasa@drumcity.co.zw", phone: "8645305146" };
const BUYER: Party = { name: "AXIS SOLUTIONS", tradeName: "AXIS SOLUTIONS", tin: "2000121345", vatNumber: "220112113", address: "14 Arundel Road Harare", email: "sales@axissol.com", phone: "" };
const LINES: Line[] = [
  { description: "TEST VATABLE", hsCode: DEFAULT_HS_CODE, quantity: "5", unitPrice: "10", category: "standard" },
  { description: "TEST NON VATABLE", hsCode: DEFAULT_HS_CODE, quantity: "5", unitPrice: "10", category: "zero" },
  { description: "TEST EXEMPT", hsCode: DEFAULT_HS_CODE, quantity: "5", unitPrice: "10", category: "exempt" },
];
const CATEGORY_LABEL: Record<TaxCategory, string> = { standard: "Standard rate", zero: "Zero-rated (0%)", exempt: "Exempt" };

const selectCls = "h-9 rounded-md border border-input bg-transparent px-2 text-sm";

function PartyFields({ title, value, onChange }: { title: string; value: Party; onChange: (p: Party) => void }) {
  const f = (k: keyof Party, label: string) => (
    <div className="flex flex-col gap-1">
      <Label>{label}</Label>
      <Input value={value[k]} onChange={(e) => onChange({ ...value, [k]: e.target.value })} />
    </div>
  );
  return (
    <fieldset className="grid gap-3 rounded-lg border bg-white p-4 sm:grid-cols-2">
      <legend className="px-1 text-sm font-semibold">{title}</legend>
      {f("name", "Name")}
      {f("tradeName", "Trade name (optional)")}
      {f("tin", "TIN")}
      {f("vatNumber", "VAT number")}
      {f("address", "Address")}
      {f("email", "Email")}
      {f("phone", "Phone")}
    </fieldset>
  );
}

export default function ZimraTestPage() {
  const router = useRouter();
  const [devices, setDevices] = useState<Device[]>([]);
  const [deviceError, setDeviceError] = useState("");
  const [rows, setRows] = useState<Row[]>([]);
  const [deviceId, setDeviceId] = useState("");
  const [currency, setCurrency] = useState<"USD" | "ZWG">("USD");
  const [rate, setRate] = useState("15.5");
  const [supplier, setSupplier] = useState<Party>(SUPPLIER);
  const [buyer, setBuyer] = useState<Party>(BUYER);
  const [lines, setLines] = useState<Line[]>(LINES);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");

  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem("zimra-test-parties") || "null");
      if (saved?.supplier) setSupplier(saved.supplier);
      if (saved?.buyer) setBuyer(saved.buyer);
    } catch {}
    fetch("/api/admin/zimra-test")
      .then((r) => r.json())
      .then((j) => {
        if (!j.success) return setDeviceError("Could not load devices.");
        setDevices(j.data.devices);
        setDeviceError(j.data.deviceError ?? "");
        setRows(j.data.invoices);
        if (j.data.devices.length === 1) setDeviceId(j.data.devices[0].id);
      })
      .catch(() => setDeviceError("Could not load devices."));
  }, []);

  const totals = useMemo(
    () =>
      computeTestInvoice(
        lines.map((l) => ({ description: l.description || "-", hsCode: l.hsCode, quantity: Number(l.quantity) || 0, unitPrice: Number(l.unitPrice) || 0, category: l.category })),
        Number(rate) || 0
      ),
    [lines, rate]
  );

  const setLine = (i: number, patch: Partial<Line>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));

  async function send() {
    setMsg("");
    if (!deviceId) return setMsg("Choose a ZIMRA test device first.");
    setBusy(true);
    try {
      try { localStorage.setItem("zimra-test-parties", JSON.stringify({ supplier, buyer })); } catch {}
      const res = await fetch("/api/admin/zimra-test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          serviceDeviceId: deviceId,
          currency,
          standardRate: Number(rate),
          supplier,
          buyer,
          lines: lines.map((l) => ({ description: l.description, hsCode: l.hsCode, quantity: Number(l.quantity), unitPrice: Number(l.unitPrice), category: l.category })),
        }),
      });
      const j = await res.json();
      if (!j.success) return setMsg(j.message || "ZIMRA test device did not take the invoice.");
      router.push(`/zimra-test/${j.data.id}`);
    } catch {
      setMsg("Something went wrong sending the invoice.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-5 p-4 lg:p-6">
      <div>
        <h1 className="text-xl font-semibold">ZIMRA test invoice</h1>
        <p className="text-sm text-muted-foreground">
          A separate tool for test invoices in the layout ZIMRA asked for. It sends only to ZIMRA <strong>test</strong> devices and never touches till sales, shop invoices or reports.
        </p>
      </div>

      <div className="grid gap-3 rounded-lg border bg-white p-4 sm:grid-cols-3">
        <div className="flex flex-col gap-1 sm:col-span-2">
          <Label>ZIMRA test device</Label>
          <select className={selectCls} value={deviceId} onChange={(e) => setDeviceId(e.target.value)}>
            <option value="">Choose a device…</option>
            {devices.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name} (device {d.deviceId}, {d.serialNumber})
              </option>
            ))}
          </select>
          {deviceError && <p className="text-xs text-red-600">{deviceError}</p>}
        </div>
        <div className="flex gap-3">
          <div className="flex flex-col gap-1">
            <Label>Currency</Label>
            <select className={selectCls} value={currency} onChange={(e) => setCurrency(e.target.value as "USD" | "ZWG")}>
              <option>USD</option>
              <option>ZWG</option>
            </select>
          </div>
          <div className="flex flex-col gap-1">
            <Label>Standard rate %</Label>
            <Input inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} className="w-24" />
          </div>
        </div>
      </div>

      <PartyFields title="Supplier" value={supplier} onChange={setSupplier} />
      <PartyFields title="Buyer" value={buyer} onChange={setBuyer} />

      <fieldset className="rounded-lg border bg-white p-4">
        <legend className="px-1 text-sm font-semibold">Items (prices exclude VAT)</legend>
        <div className="flex flex-col gap-2">
          {lines.map((l, i) => (
            <div key={i} className="grid grid-cols-2 items-end gap-2 sm:grid-cols-[2fr_1fr_70px_80px_150px_90px_auto]">
              <div className="col-span-2 sm:col-span-1"><Label className="text-xs">Description</Label><Input value={l.description} onChange={(e) => setLine(i, { description: e.target.value })} /></div>
              <div><Label className="text-xs">HS code</Label><Input value={l.hsCode} onChange={(e) => setLine(i, { hsCode: e.target.value })} /></div>
              <div><Label className="text-xs">Qty</Label><Input inputMode="decimal" value={l.quantity} onChange={(e) => setLine(i, { quantity: e.target.value })} /></div>
              <div><Label className="text-xs">Price</Label><Input inputMode="decimal" value={l.unitPrice} onChange={(e) => setLine(i, { unitPrice: e.target.value })} /></div>
              <div className="flex flex-col gap-1">
                <Label className="text-xs">Tax</Label>
                <select className={selectCls} value={l.category} onChange={(e) => setLine(i, { category: e.target.value as TaxCategory })}>
                  {(Object.keys(CATEGORY_LABEL) as TaxCategory[]).map((c) => <option key={c} value={c}>{CATEGORY_LABEL[c]}</option>)}
                </select>
              </div>
              <div className="pb-2 text-sm tabular-nums">VAT {lineVatText(totals.lines[i])}</div>
              <Button type="button" variant="ghost" size="sm" disabled={lines.length === 1} onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}>Remove</Button>
            </div>
          ))}
        </div>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
          <Button type="button" variant="outline" size="sm" onClick={() => setLines((ls) => [...ls, { description: "", hsCode: DEFAULT_HS_CODE, quantity: "1", unitPrice: "0", category: "standard" }])}>Add item</Button>
          <div className="text-sm tabular-nums">
            Subtotal {money(totals.subtotal)} · VAT {money(totals.totalVat)} · <strong>Total {currency} {money(totals.total)}</strong>
          </div>
        </div>
      </fieldset>

      {msg && <p className="text-sm text-red-600">{msg}</p>}
      <div className="flex items-center gap-3">
        <Button onClick={send} disabled={busy}>{busy ? "Sending to ZIMRA…" : "Send to ZIMRA test device and open invoice"}</Button>
        <span className="text-xs text-muted-foreground">A sent invoice cannot be undone on the device.</span>
      </div>

      {rows.length > 0 && (
        <div className="rounded-lg border bg-white p-4">
          <h2 className="mb-2 text-sm font-semibold">Earlier test invoices</h2>
          <ul className="divide-y text-sm">
            {rows.map((r) => (
              <li key={r._id} className="flex items-center justify-between py-2">
                <Link className="underline" href={`/zimra-test/${r._id}`}>{r.customerRef}</Link>
                <span className="tabular-nums">{r.currency} {money(r.total)}</span>
                <span className={r.status === "fiscalised" ? "text-green-700" : "text-red-600"}>{r.status}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import TestInvoiceSheet, { type SheetInvoice } from "@/components/zimra-test/TestInvoiceSheet";

type Doc = SheetInvoice & { error?: string };

export default function ZimraTestInvoicePage() {
  const { id } = useParams<{ id: string }>();
  const [inv, setInv] = useState<Doc | null>(null);
  const [err, setErr] = useState("");

  useEffect(() => {
    fetch(`/api/admin/zimra-test/${id}`)
      .then((r) => r.json())
      .then((j) => (j.success ? setInv(j.data) : setErr(j.message || "Not found")))
      .catch(() => setErr("Could not load the invoice."));
  }, [id]);

  return (
    <div className="flex flex-col gap-4 p-4 lg:p-6">
      <div className="flex flex-wrap items-center gap-3 print:hidden">
        <Button variant="outline" asChild>
          <Link href="/zimra-test">Back</Link>
        </Button>
        <Button onClick={() => window.print()} disabled={!inv}>
          Print / save as PDF
        </Button>
        {inv && inv.status !== "fiscalised" && (
          <span className="text-sm text-red-600">
            ZIMRA did not accept this one ({inv.status}){inv.error ? `: ${inv.error}` : ""}. It has no QR code, so do not send it as evidence.
          </span>
        )}
      </div>
      {err && <p className="text-sm text-red-600">{err}</p>}
      {inv && (
        <div className="overflow-x-auto">
          <TestInvoiceSheet inv={inv} />
        </div>
      )}
    </div>
  );
}

import { model, models, Schema } from "mongoose";

/** ZIMRA test-invoice mini app only. Its own collection; the till, shop and reports never read it. */
export interface IZimraTestInvoice {
  customerRef: string;
  serviceDeviceId: string;
  currency: string;
  standardRate: number;
  supplier: Record<string, string>;
  buyer: Record<string, string>;
  lines: { description: string; hsCode: string; quantity: number; unitPrice: number; category: string; taxPercent: number | null; net: number; vat: number }[];
  subtotal: number;
  totalVat: number;
  total: number;
  status: "fiscalised" | "queued" | "rejected";
  result?: Record<string, unknown>;
  error?: string;
  createdBy?: string;
}

const schema = new Schema<IZimraTestInvoice>(
  {
    customerRef: { type: String, required: true, unique: true },
    serviceDeviceId: { type: String, required: true },
    currency: { type: String, required: true },
    standardRate: { type: Number, required: true },
    supplier: { type: Schema.Types.Mixed, default: {} },
    buyer: { type: Schema.Types.Mixed, default: {} },
    lines: { type: [Object], default: [] },
    subtotal: Number,
    totalVat: Number,
    total: Number,
    status: { type: String, enum: ["fiscalised", "queued", "rejected"], required: true },
    result: { type: Schema.Types.Mixed },
    error: String,
    createdBy: String,
  },
  { timestamps: true, collection: "zimra_test_invoices" }
);

const ZimraTestInvoice = models?.ZimraTestInvoice || model<IZimraTestInvoice>("ZimraTestInvoice", schema);
export default ZimraTestInvoice;

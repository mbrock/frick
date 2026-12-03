import { limitedText } from "./security";
import type { ServiceEnv } from "./env";
export interface Account {
  account: string;
  customer: string;
  iban: string;
  currency: string;
  balance: number;
  available: number;
}
export interface Party {
  name?: string;
  iban?: string;
  bic?: string;
  address?: string;
  buildingNumber?: string;
  postalcode?: string;
  city?: string;
  country?: string;
}
export interface Transaction {
  orderId: number;
  transactionNr?: string;
  customId: string;
  type?: string;
  charge?: string;
  amount: number;
  currency: string;
  state: string;
  reference?: string;
  bookingDate?: string;
  valuta?: string;
  direction?: string;
  creditor: Party;
  debitor: Party;
}
export interface Page<T> {
  moreResults?: boolean;
  resultSetSize?: number;
  transactions?: T[];
  accounts?: Account[];
}
export const paymentTypes = {
  SEPA: "SEPA",
  SEPA_INSTANT: "SEPA Instant",
  FOREIGN: "International (SWIFT)",
} as const;
// Currencies the Chapel relay accepts for FOREIGN payments; SEPA is EUR only.
export const currencies = ["EUR", "GBP", "CHF", "SEK"] as const;
export const charges = { SHA: "Shared (SHA)", OUR: "I pay all (OUR)", BEN: "Recipient pays (BEN)" } as const;
export interface Payment {
  customId: string;
  type: keyof typeof paymentTypes;
  amount: number;
  currency: string;
  reference: string;
  charge?: keyof typeof charges;
  debitor: { iban: string };
  creditor: {
    name: string;
    iban: string;
    bic?: string;
    address: string;
    buildingNumber?: string;
    postalcode: string;
    city: string;
    country: string;
  };
}
export class Bank {
  constructor(private env: ServiceEnv) {}
  private async request<T>(
    path: string,
    method = "GET",
    data?: unknown,
  ): Promise<T> {
    if (!this.env.RELAY_URL || !this.env.RELAY_TOKEN)
      throw new Error("The private banking relay is not configured.");
    const response = await fetch(this.env.RELAY_URL + path, {
      method,
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${this.env.RELAY_TOKEN}`,
        ...(data === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: data === undefined ? undefined : JSON.stringify(data),
      redirect: "manual",
      signal: AbortSignal.timeout(45000),
    });
    if (!response.ok) {
      let detail = "";
      try {
        detail =
          (JSON.parse(await limitedText(response, 65536)) as { error?: string })
            .error ?? "";
      } catch {}
      throw new Error(
        `Banking relay error (HTTP ${response.status})${detail ? `: ${detail}` : ""}. Check pending orders before retrying creation.`,
      );
    }
    return JSON.parse(await limitedText(response, 4 * 1024 * 1024)) as T;
  }
  async accounts(): Promise<Account[]> {
    if (this.env.MODE === "demo")
      return [
        {
          account: "100/001",
          customer: "100 Example Owner",
          iban: "DE89370400440532013000",
          currency: "EUR",
          balance: 12500,
          available: 12500,
        },
      ];
    const result = await this.request<Page<Transaction>>("/accounts");
    if (result.moreResults) throw new Error("Account list is incomplete.");
    return result.accounts ?? [];
  }
  async transactions(
    account: Account,
    query: URLSearchParams,
  ): Promise<Page<Transaction>> {
    if (this.env.MODE === "demo")
      return {
        transactions:
          query.get("status") !== "BOOKED"
            ? []
            : [
                {
                  orderId: 42,
                  customId: "demo-42",
                  amount: 75,
                  currency: "EUR",
                  state: "BOOKED",
                  reference: "Example invoice",
                  bookingDate: "2026-10-02",
                  direction: "DEBIT",
                  creditor: {
                    name: "Example recipient",
                    iban: "DE12500105170648489890",
                  },
                  debitor: { iban: account.iban },
                },
              ],
        moreResults: false,
      };
    const parameters = new URLSearchParams({
      account: account.iban,
      offset: query.get("firstPosition") ?? "0",
      limit: query.get("maxResults") ?? "100",
    });
    if (query.get("status")) parameters.set("status", query.get("status")!);
    return this.request("/transactions?" + parameters);
  }
  async order(id: string): Promise<Transaction> {
    if (this.env.MODE === "demo")
      return {
        orderId: Number(id),
        customId: "demo",
        amount: 75,
        currency: "EUR",
        state: "PREPARED",
        reference: "Example payment",
        creditor: { name: "Example recipient", iban: "DE12500105170648489890" },
        debitor: { iban: "DE89370400440532013000" },
      };
    const result = await this.request<Page<Transaction>>(
      "/orders/" + encodeURIComponent(id),
    );
    if (!result.transactions?.[0]) throw new Error("Order not found.");
    return result.transactions[0];
  }
  async create(payment: Payment): Promise<Transaction[]> {
    if (this.env.MODE === "demo")
      return [{ ...payment, orderId: 12345, state: "PREPARED" }];
    return (
      (await this.request<Page<Transaction>>("/payments", "POST", payment))
        .transactions ?? []
    );
  }
}
export function iban(raw: string): string {
  const value = raw.replace(/\s/g, "").toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(value))
    throw new Error("Enter a valid IBAN.");
  const moved = value.slice(4) + value.slice(0, 4);
  let remainder = 0;
  for (const char of moved)
    for (const digit of /[A-Z]/.test(char)
      ? String(char.charCodeAt(0) - 55)
      : char)
      remainder = (remainder * 10 + Number(digit)) % 97;
  if (remainder !== 1) throw new Error("IBAN checksum is incorrect.");
  return value;
}
// Transliterates to the bank's SEPA character set exactly as the Chapel relay
// does, so the review shows the spelling the bank receives (Rīga → Riga).
const special: Record<string, string> = { ß: "ss", Æ: "AE", æ: "ae", Œ: "OE", œ: "oe", Ø: "O", ø: "o", Đ: "D", đ: "d", Ð: "D", ð: "d", Ł: "L", ł: "l", Þ: "TH", þ: "th", ı: "i", "&": "+", "’": "'", "‘": "'", "–": "-", "—": "-", '"': "'", "“": "'", "”": "'", _: "-", "\t": " " };
export function bankText(label: string, raw: string, max: number, required = true): string {
  let out = "";
  for (const char of raw.normalize("NFD")) {
    if (/\p{Mn}/u.test(char)) continue;
    if (special[char]) out += special[char];
    else if (/^[A-Za-z0-9\/?:().,'+\- ]$/.test(char)) out += char;
    else throw new Error(`${label} contains “${char}”, which the bank does not accept.`);
  }
  out = out.trim().replace(/\s+/g, " ");
  if (required && !out) throw new Error(`${label} is required.`);
  if (out.length > max) throw new Error(`${label} must be at most ${max} characters.`);
  return out;
}
export function paymentFromForm(
  form: URLSearchParams,
  accounts: Account[],
): Payment {
  const value = (name: string) => (form.get(name) ?? "").trim();
  const type = value("type") || "SEPA";
  if (!Object.hasOwn(paymentTypes, type)) throw new Error("Choose a payment method.");
  const currency = value("currency") || "EUR";
  if (!(currencies as readonly string[]).includes(currency)) throw new Error("Choose a supported currency.");
  const from = iban(value("from"));
  const source = accounts.find((a) => a.iban.replace(/\s/g, "").toUpperCase() === from);
  if (!source) throw new Error("Select one of your accounts.");
  let charge: Payment["charge"], bic: string | undefined;
  if (type === "FOREIGN") {
    charge = (value("charge") || "SHA") as Payment["charge"];
    if (!Object.hasOwn(charges, charge!)) throw new Error("Choose who pays the charges.");
    bic = value("bic").replace(/\s/g, "").toUpperCase();
    if (!/^[A-Z]{6}[A-Z2-9][A-NP-Z0-9]([A-Z0-9]{3})?$/.test(bic))
      throw new Error("Enter the recipient bank's BIC for an international payment.");
  } else if (currency !== "EUR" || source.currency !== "EUR")
    throw new Error("SEPA payments are in EUR from your EUR account. Choose International (SWIFT) for other currencies.");
  const amount = value("amount");
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(amount) || Number(amount) <= 0)
    throw new Error("Enter a positive amount with at most two decimal places.");
  const country = value("country").toUpperCase();
  if (!/^[A-Z]{2}$/.test(country))
    throw new Error("Enter the recipient country as a two-letter ISO code, such as LV or GB.");
  const customId = value("customId");
  if (!/^frick-worker-[a-f0-9-]{36}$/.test(customId))
    throw new Error("Start a new payment to obtain its reference.");
  const buildingNumber = bankText("Building number", value("buildingNumber"), 16, false);
  return {
    customId,
    type: type as Payment["type"],
    amount: Number(amount),
    currency,
    reference: bankText("Reference", value("reference"), 140, false),
    ...(charge ? { charge } : {}),
    debitor: { iban: from },
    creditor: {
      name: bankText("Recipient name", value("name"), 35),
      iban: iban(value("to")),
      ...(bic ? { bic } : {}),
      address: bankText("Street", value("address"), 70),
      ...(buildingNumber ? { buildingNumber } : {}),
      postalcode: bankText("Postal code", value("postalcode"), 11),
      city: bankText("City", value("city"), 70),
      country,
    },
  };
}
// The form fields that reproduce a payment, for revalidating a signed review.
export function paymentFields(p: Payment): URLSearchParams {
  const { creditor: c } = p;
  return new URLSearchParams({
    type: p.type, currency: p.currency, charge: p.charge ?? "", from: p.debitor.iban,
    to: c.iban, bic: c.bic ?? "", name: c.name, address: c.address,
    buildingNumber: c.buildingNumber ?? "", postalcode: c.postalcode, city: c.city,
    country: c.country, amount: String(p.amount), reference: p.reference, customId: p.customId,
  });
}

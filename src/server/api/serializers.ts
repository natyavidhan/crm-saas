/**
 * Stable public JSON shapes for the REST API. Internal columns (normalised keys, organisation
 * ids, encrypted data) are never exposed.
 */
type Decimalish = { toString(): string } | number | null | undefined;
const num = (v: Decimalish) => (v === null || v === undefined ? null : Number(v.toString()));
const ref = (r: { id: string; name: string } | null | undefined) => (r ? { id: r.id, name: r.name } : null);
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

interface LeadLike {
  id: string;
  firstName: string;
  lastName: string | null;
  email: string | null;
  phone: string | null;
  companyName: string | null;
  jobTitle: string | null;
  website: string | null;
  city: string | null;
  state: string | null;
  country: string | null;
  postalCode: string | null;
  status: string;
  score: number;
  estimatedValue: Decimalish;
  description: string | null;
  customFields: unknown;
  emailOptIn: boolean;
  whatsappOptIn: boolean;
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  utmTerm: string | null;
  utmContent: string | null;
  convertedContactId: string | null;
  convertedDealId: string | null;
  lastActivityAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  stage?: { id: string; name: string } | null;
  source?: { id: string; name: string } | null;
  owner?: { id: string; name: string } | null;
  tags?: { tag: { id: string; name: string } }[];
}

export function leadOut(l: LeadLike) {
  return {
    id: l.id,
    firstName: l.firstName,
    lastName: l.lastName,
    email: l.email,
    phone: l.phone,
    companyName: l.companyName,
    jobTitle: l.jobTitle,
    website: l.website,
    city: l.city,
    state: l.state,
    country: l.country,
    postalCode: l.postalCode,
    status: l.status,
    score: l.score,
    estimatedValue: num(l.estimatedValue),
    description: l.description,
    stage: ref(l.stage),
    source: ref(l.source),
    owner: ref(l.owner),
    tags: l.tags?.map((t) => t.tag.name) ?? [],
    customFields: (l.customFields as Record<string, unknown>) ?? {},
    emailOptIn: l.emailOptIn,
    whatsappOptIn: l.whatsappOptIn,
    utm: { source: l.utmSource, medium: l.utmMedium, campaign: l.utmCampaign, term: l.utmTerm, content: l.utmContent },
    convertedContactId: l.convertedContactId,
    convertedDealId: l.convertedDealId,
    lastActivityAt: iso(l.lastActivityAt),
    createdAt: iso(l.createdAt),
    updatedAt: iso(l.updatedAt),
  };
}

interface ContactLike {
  id: string;
  firstName: string;
  lastName: string | null;
  email: string | null;
  phone: string | null;
  jobTitle: string | null;
  lifecycleStage: string;
  companyId: string | null;
  city: string | null;
  state: string | null;
  country: string | null;
  postalCode: string | null;
  gstin: string | null;
  emailOptIn: boolean;
  whatsappOptIn: boolean;
  customerSince: Date | null;
  customFields: unknown;
  description: string | null;
  archivedAt: Date | null;
  lastActivityAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  company?: { id: string; name: string } | null;
  owner?: { id: string; name: string } | null;
  tags?: { tag: { id: string; name: string } }[];
}

export function contactOut(c: ContactLike) {
  return {
    id: c.id,
    firstName: c.firstName,
    lastName: c.lastName,
    email: c.email,
    phone: c.phone,
    jobTitle: c.jobTitle,
    lifecycleStage: c.lifecycleStage,
    company: c.company ? ref(c.company) : c.companyId ? { id: c.companyId, name: null } : null,
    owner: ref(c.owner),
    city: c.city,
    state: c.state,
    country: c.country,
    postalCode: c.postalCode,
    gstin: c.gstin,
    tags: c.tags?.map((t) => t.tag.name) ?? [],
    customFields: (c.customFields as Record<string, unknown>) ?? {},
    emailOptIn: c.emailOptIn,
    whatsappOptIn: c.whatsappOptIn,
    customerSince: iso(c.customerSince),
    description: c.description,
    archived: Boolean(c.archivedAt),
    lastActivityAt: iso(c.lastActivityAt),
    createdAt: iso(c.createdAt),
    updatedAt: iso(c.updatedAt),
  };
}

interface DealLike {
  id: string;
  title: string;
  value: Decimalish;
  currency: string;
  status: string;
  probability: number | null;
  expectedCloseDate: Date | null;
  pipelineId: string;
  contactId: string | null;
  companyId: string | null;
  leadId: string | null;
  description: string | null;
  customFields: unknown;
  wonAt: Date | null;
  lostAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  stage?: { id: string; name: string; probability?: number } | null;
  pipeline?: { id: string; name: string } | null;
  owner?: { id: string; name: string } | null;
  lostReason?: { id: string; name: string } | null;
}

export function dealOut(d: DealLike) {
  return {
    id: d.id,
    title: d.title,
    value: num(d.value),
    currency: d.currency,
    status: d.status,
    probability: d.probability ?? d.stage?.probability ?? null,
    expectedCloseDate: iso(d.expectedCloseDate),
    pipeline: d.pipeline ? ref(d.pipeline) : { id: d.pipelineId, name: null },
    stage: ref(d.stage),
    owner: ref(d.owner),
    contactId: d.contactId,
    companyId: d.companyId,
    leadId: d.leadId,
    lostReason: ref(d.lostReason),
    description: d.description,
    customFields: (d.customFields as Record<string, unknown>) ?? {},
    wonAt: iso(d.wonAt),
    lostAt: iso(d.lostAt),
    createdAt: iso(d.createdAt),
    updatedAt: iso(d.updatedAt),
  };
}

interface TaskLike {
  id: string;
  title: string;
  description: string | null;
  type: string;
  priority: string;
  status: string;
  dueAt: Date | null;
  startAt: Date | null;
  endAt: Date | null;
  completedAt: Date | null;
  leadId: string | null;
  contactId: string | null;
  companyId: string | null;
  dealId: string | null;
  createdAt: Date;
  updatedAt: Date;
  assignee?: { id: string; name: string } | null;
}

export function taskOut(t: TaskLike) {
  return {
    id: t.id,
    title: t.title,
    description: t.description,
    type: t.type,
    priority: t.priority,
    status: t.status,
    dueAt: iso(t.dueAt),
    startAt: iso(t.startAt),
    endAt: iso(t.endAt),
    completedAt: iso(t.completedAt),
    assignee: ref(t.assignee),
    leadId: t.leadId,
    contactId: t.contactId,
    companyId: t.companyId,
    dealId: t.dealId,
    createdAt: iso(t.createdAt),
    updatedAt: iso(t.updatedAt),
  };
}

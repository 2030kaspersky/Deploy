import { PDFDocument, degrees } from 'pdf-lib';
import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';

type Profile = {
  userId: string;
  email: string;
  name: string;
  orgId: string;
  role: 'owner' | 'member' | 'platform_admin';
  accountType: 'school' | 'individual' | 'platform';
};

type PortalKind = 'platform' | 'school' | 'individual';

type Organization = {
  orgId: string;
  type: 'school' | 'individual';
  name: string;
  ownerUserId: string;
  ownerEmail: string;
  createdAt: string;
  storageProvider: 'onedrive';
  storageState: 'not_connected';
};

type PlatformOrganization = {
  orgId: string;
  type: 'school' | 'individual';
  name: string;
  ownerEmail: string;
  createdAt: string;
  lastSeenAt: string;
};

type Membership = {
  orgId: string;
  email: string;
  name: string;
  role: 'member';
  status: 'invited' | 'active' | 'disabled';
  invitedBy: string;
  invitedAt: string;
  userId?: string;
  memberRecordId?: string;
};

type Signer = {
  email: string;
  name: string;
  action: 'sign' | 'approve' | 'acknowledge';
  order: number;
  status: 'pending' | 'completed';
  actedAt?: string;
  userId?: string;
};

type DocumentRecord = {
  docId: string;
  orgId: string;
  code: string;
  title: string;
  category: string;
  description: string;
  dueDate: string;
  fileName: string;
  createdAt: string;
  createdBy: string;
  status: 'awaiting_signatures' | 'completed' | 'archived';
  signers: Signer[];
  originalPath: string;
  workingPath: string;
  finalPath: string;
  originalHash: string;
  workingHash: string;
  finalHash?: string;
  completedAt?: string;
  verificationToken: string;
  verificationTokenHash: string;
  summaryRecordId: string;
  storageState: 'platform_temporary' | 'awaiting_subscriber_storage';
};

type DocumentSummary = {
  docId: string;
  code: string;
  title: string;
  category: string;
  dueDate: string;
  createdAt: string;
  status: DocumentRecord['status'];
  signerEmails: string[];
  signersTotal: number;
  signersCompleted: number;
};

const iso = () => new Date().toISOString();
const norm = (value: string) => value.trim().toLowerCase();
const hash = (value: string | Buffer) =>
  createHash('sha256').update(value).digest('hex');
const emailTable = (email: string) => `membership-email:${hash(norm(email))}`;

async function singleton<T>(
  table: string
): Promise<(T & { id: string }) | null> {
  const { items } = await db.list<T>(table, { limit: 1 });
  return items[0] ?? null;
}

async function saveSingleton(table: string, record: Record<string, unknown>) {
  const current = await singleton<Record<string, unknown>>(table);
  if (current) {
    const { id } = current;
    const [ok] = await db.update(table, [{ id, record }]);
    if (!ok) throw new Error('تعذر تحديث البيانات');
    return id;
  }
  const [id] = await db.add(table, [record]);
  if (!id) throw new Error('تعذر حفظ البيانات');
  return id;
}

async function getOrg(orgId: string) {
  return singleton<Organization>(`org:${orgId}`);
}

async function getConfiguredPlatformAdminEmail() {
  const names = await secrets.listSecretNames();
  if (!names.includes('HADHAM_PLATFORM_ADMIN_EMAIL')) return null;
  try {
    return norm(await secrets.readSecret('HADHAM_PLATFORM_ADMIN_EMAIL'));
  } catch {
    return null;
  }
}

async function syncPlatformOrganization(org: Organization) {
  const { items } = await db.list<PlatformOrganization>(
    'platform-organizations',
    { limit: 200 }
  );
  const current = items.find(item => item.orgId === org.orgId);
  const record: PlatformOrganization = {
    orgId: org.orgId,
    type: org.type,
    name: org.name,
    ownerEmail: norm(org.ownerEmail),
    createdAt: org.createdAt,
    lastSeenAt: iso(),
  };

  if (current) {
    await db.update('platform-organizations', [
      {
        id: current.id,
        record: record as unknown as Record<string, unknown>,
      },
    ]);
    return;
  }

  await db.add('platform-organizations', [
    record as unknown as Record<string, unknown>,
  ]);
}

async function activateInvitation(
  userId: string,
  email: string,
  displayName: string
) {
  const invite = await singleton<Membership>(emailTable(email));
  if (!invite || invite.status === 'disabled') return null;
  const activated: Membership = {
    ...invite,
    userId,
    status: 'active',
  };
  const indexId = invite.id;
  const { id: _removed, ...indexRecord } = activated as Membership & {
    id?: string;
  };
  await db.update(emailTable(email), [
    { id: indexId, record: indexRecord as unknown as Record<string, unknown> },
  ]);

  if (invite.memberRecordId) {
    const [member] = await db.get<Membership>(`members:${invite.orgId}`, [
      invite.memberRecordId,
    ]);
    if (member) {
      await db.update(`members:${invite.orgId}`, [
        {
          id: invite.memberRecordId,
          record: { ...member, status: 'active', userId } as unknown as Record<
            string,
            unknown
          >,
        },
      ]);
    }
  }

  const profile: Profile = {
    userId,
    email: norm(email),
    name: displayName || invite.name,
    orgId: invite.orgId,
    role: 'member',
    accountType: 'school',
  };
  await saveSingleton(
    `profile:${userId}`,
    profile as unknown as Record<string, unknown>
  );
  return profile;
}

async function resolveProfile(userId: string, email?: string, name?: string) {
  let profile = await singleton<Profile>(`profile:${userId}`);
  if (!profile && email) {
    const activated = await activateInvitation(userId, email, name || '');
    if (activated) profile = { ...activated, id: 'virtual' };
  }
  return profile;
}

async function audit(
  docId: string,
  orgId: string,
  actorEmail: string,
  event: string,
  detail: string
) {
  await db.add(`audit:${docId}`, [
    {
      docId,
      orgId,
      actorEmail,
      event,
      detail,
      at: iso(),
    },
  ]);
}

async function newCode() {
  for (let i = 0; i < 8; i += 1) {
    const code = `HDM-${new Date().getFullYear()}-${randomInt(100000, 1000000)}`;
    const existing = await singleton<Record<string, unknown>>(
      `verify-code:${hash(code)}`
    );
    if (!existing) return code;
  }
  return `HDM-${new Date().getFullYear()}-${randomBytes(4).toString('hex').toUpperCase()}`;
}

function summarize(doc: DocumentRecord): DocumentSummary {
  return {
    docId: doc.docId,
    code: doc.code,
    title: doc.title,
    category: doc.category,
    dueDate: doc.dueDate,
    createdAt: doc.createdAt,
    status: doc.status,
    signerEmails: doc.signers.map(s => norm(s.email)),
    signersTotal: doc.signers.length,
    signersCompleted: doc.signers.filter(s => s.status === 'completed').length,
  };
}

async function updateSummary(doc: DocumentRecord) {
  const [current] = await db.get<DocumentSummary>(`docs:${doc.orgId}`, [
    doc.summaryRecordId,
  ]);
  if (!current) return;
  await db.update(`docs:${doc.orgId}`, [
    {
      id: doc.summaryRecordId,
      record: summarize(doc) as unknown as Record<string, unknown>,
    },
  ]);
}

async function canAccess(profile: Profile, doc: DocumentRecord) {
  if (profile.orgId !== doc.orgId) return false;
  if (profile.role === 'owner') return true;
  return doc.signers.some(s => norm(s.email) === norm(profile.email));
}

type SignatureRequest = {
  signatureDataUrl?: string;
  pageNumber?: number;
  width?: number;
  color?: string;
  source?: 'draw' | 'image';
  xRatio?: number;
  yRatio?: number;
  viewportWidth?: number;
  viewportHeight?: number;
  visualLeftRatio?: number;
  visualTopRatio?: number;
  visualWidthRatio?: number;
  visualHeightRatio?: number;
  pdfX?: number;
  pdfY?: number;
  pdfWidth?: number;
  pdfHeight?: number;
  pdfRotation?: number;
};

async function stampSignature(
  pdfBase64: string,
  body: SignatureRequest
): Promise<{ pdfBase64: string; auditDetail: string }> {
  const dataUrl = body.signatureDataUrl || '';
  const marker = 'data:image/png;base64,';
  if (!dataUrl.startsWith(marker))
    throw new Error('SIGNATURE_MISSING');

  const signatureBase64 = dataUrl.slice(marker.length);
  if (signatureBase64.length > 2_500_000)
    throw new Error('SIGNATURE_TOO_LARGE');

  const pdf = await PDFDocument.load(Buffer.from(pdfBase64, 'base64'));
  const png = await pdf.embedPng(
    Buffer.from(signatureBase64, 'base64')
  );
  const pages = pdf.getPages();
  const requestedPage = Number(body.pageNumber ?? pages.length);
  if (
    !Number.isInteger(requestedPage) ||
    requestedPage < 1 ||
    requestedPage > pages.length
  ) {
    throw new Error('INVALID_PAGE');
  }

  const page = pages[requestedPage - 1];
  const cropBox = page.getCropBox();
  const rotationValue = ((page.getRotation().angle % 360) + 360) % 360;
  const rotation = rotationValue === 90 || rotationValue === 180 || rotationValue === 270 ? rotationValue : 0;
  const displayWidth = rotation === 90 || rotation === 270 ? cropBox.height : cropBox.width;
  const displayHeight = rotation === 90 || rotation === 270 ? cropBox.width : cropBox.height;
  const margin = 16;
  const maxWidth = Math.min(260, Math.max(70, displayWidth - margin * 2));
  const requestedWidth = Number(body.width ?? 140);
  if (!Number.isFinite(requestedWidth)) throw new Error('INVALID_SIZE');
  const width = Math.max(70, Math.min(maxWidth, requestedWidth));
  let scaled = png.scale(width / png.width);
  if (scaled.height > displayHeight - margin * 2) scaled = png.scale((displayHeight - margin * 2) / png.height);
  const xRatio = Math.max(0, Math.min(1, Number(body.xRatio ?? 0.72)));
  const yRatio = Math.max(0, Math.min(1, Number(body.yRatio ?? 0.82)));
  const directLeft = Number(body.visualLeftRatio);
  const directTop = Number(body.visualTopRatio);
  const directWidth = Number(body.visualWidthRatio);
  const directHeight = Number(body.visualHeightRatio);
  const hasDirectGeometry = [directLeft, directTop, directWidth, directHeight].every(Number.isFinite) && directWidth > 0 && directHeight > 0;
  const pdfX = Number(body.pdfX);
  const pdfY = Number(body.pdfY);
  const pdfWidth = Number(body.pdfWidth);
  const pdfHeight = Number(body.pdfHeight);
  const pdfRotationRaw = Number(body.pdfRotation);
  const maxPdfExtent = Math.max(cropBox.width, cropBox.height) * 1.5;
  const hasPdfGeometry = [pdfX, pdfY, pdfWidth, pdfHeight, pdfRotationRaw].every(Number.isFinite) && pdfWidth > 0 && pdfHeight > 0 && pdfWidth <= maxPdfExtent && pdfHeight <= maxPdfExtent;
  const pdfRotation = ((Math.round(pdfRotationRaw / 90) * 90) % 360 + 360) % 360;
  const viewportWidth = Number(body.viewportWidth ?? displayWidth);
  const viewportHeight = Number(body.viewportHeight ?? displayHeight);
  const viewportScaleX = displayWidth / Math.max(1, viewportWidth);
  const viewportScaleY = displayHeight / Math.max(1, viewportHeight);
  const visualWidth = scaled.width;
  const visualHeight = scaled.height;
  const availableX = Math.max(0, displayWidth - visualWidth);
  const availableY = Math.max(0, displayHeight - visualHeight);
  const visualLeft = xRatio * availableX;
  const visualTop = yRatio * availableY;
  const vx = visualLeft / Math.max(1, viewportScaleX);
  const vy = visualTop / Math.max(1, viewportScaleY);
  const vw = visualWidth / Math.max(1, viewportScaleX);
  const vh = visualHeight / Math.max(1, viewportScaleY);
  const sx = hasDirectGeometry ? Math.max(0, Math.min(1, directLeft)) * displayWidth : vx * viewportScaleX;
  const sy = hasDirectGeometry ? Math.max(0, Math.min(1, directTop)) * displayHeight : vy * viewportScaleY;
  const sw = hasDirectGeometry ? Math.max(0.001, Math.min(1, directWidth)) * displayWidth : vw * viewportScaleX;
  const sh = hasDirectGeometry ? Math.max(0.001, Math.min(1, directHeight)) * displayHeight : vh * viewportScaleY;
  let x = cropBox.x + sx;
  let y = cropBox.y + cropBox.height - sy - sh;
  let drawWidth = sw;
  let drawHeight = sh;
  let imageRotation = degrees(0);

  if (hasPdfGeometry) {
    x = pdfX;
    y = pdfY;
    drawWidth = pdfWidth;
    drawHeight = pdfHeight;
    imageRotation = degrees(pdfRotation);
  } else if (rotation === 90) {
    x = cropBox.x + sy + sh;
    y = cropBox.y + sx;
    drawWidth = sh;
    drawHeight = sw;
    imageRotation = degrees(90);
  } else if (rotation === 180) {
    x = cropBox.x + cropBox.width - sx;
    y = cropBox.y + sy + sh;
    imageRotation = degrees(180);
  } else if (rotation === 270) {
    x = cropBox.x + cropBox.width - sy - sh;
    y = cropBox.y + cropBox.height - sx;
    drawWidth = sh;
    drawHeight = sw;
    imageRotation = degrees(270);
  }
  page.drawImage(png, { x, y, width: drawWidth, height: drawHeight, rotate: imageRotation });

  const output = await pdf.saveAsBase64({ dataUri: false });
  const horizontalPercent = Math.round(xRatio * 100);
  const verticalPercent = Math.round(yRatio * 100);
  const auditDetail =
    ` — الصفحة ${requestedPage}، الموضع الحر (${horizontalPercent}% أفقي، ${verticalPercent}% رأسي)، الحجم ${Math.round(width)}، المصدر ${body.source === 'image' ? 'صورة مرفوعة' : 'رسم مباشر'}، اللون ${body.color || '#111827'}`;

  return { pdfBase64: output, auditDetail };
}

function signatureErrorResponse(message: string) {
  if (message === 'SIGNATURE_MISSING')
    return error('ارسم توقيعك أو ارفع صورة التوقيع أولًا', 400);
  if (message === 'SIGNATURE_TOO_LARGE')
    return error('صورة التوقيع أكبر من الحد المسموح', 413);
  if (message === 'INVALID_PAGE')
    return error('رقم صفحة التوقيع غير صحيح', 400);
  if (message === 'INVALID_SIZE')
    return error('حجم التوقيع غير صحيح', 400);
  return error('تعذر تجهيز التوقيع', 400);
}

export const handler = router({
  'GET /api/_healthcheck': [async () => json({ ok: true, service: 'hadham' })],

  'POST /api/portal-session': [
    requireAuth(),
    async ctx => {
      const body = ctx.body as { portal?: PortalKind };
      const portal = body.portal;
      if (
        portal !== 'platform' &&
        portal !== 'school' &&
        portal !== 'individual'
      ) {
        return error('بوابة الدخول غير صحيحة', 400);
      }

      const userId = ctx.user!.userId;
      const email = norm(ctx.user?.email || '');
      if (!email) return error('البريد الإلكتروني مطلوب للدخول', 400);

      if (portal === 'platform') {
        const configuredEmail = await getConfiguredPlatformAdminEmail();
        if (!configuredEmail) {
          return error(
            'حساب مدير المنصة لم يتم تهيئته بعد. يلزم تحديد البريد الإداري من إعدادات حذام.',
            503
          );
        }
        if (email !== configuredEmail) {
          return error('هذا الحساب غير مخول للدخول إلى إدارة المنصة', 403);
        }

        const existing = await singleton<Profile>(`profile:${userId}`);
        if (existing && existing.role !== 'platform_admin') {
          return error(
            'البريد الإداري مستخدم كحساب مشترك. استخدم بريدًا مستقلاً لمدير المنصة لمنع تداخل الأدوار.',
            409
          );
        }

        const profile: Profile =
          existing && existing.role === 'platform_admin'
            ? existing
            : {
                userId,
                email,
                name: ctx.user?.name || 'مدير المنصة',
                orgId: 'platform',
                role: 'platform_admin',
                accountType: 'platform',
              };

        if (!existing) {
          await saveSingleton(
            `profile:${userId}`,
            profile as unknown as Record<string, unknown>
          );
        }

        return json({
          onboarded: true,
          portal: 'platform',
          profile,
          org: null,
        });
      }

      const profile =
        portal === 'school'
          ? await resolveProfile(userId, email, ctx.user?.name)
          : await singleton<Profile>(`profile:${userId}`);

      if (!profile) {
        return json({
          onboarded: false,
          portal,
          email,
          name: ctx.user?.name || '',
          requiredAccountType: portal,
        });
      }

      const validSchool =
        portal === 'school' &&
        profile.accountType === 'school' &&
        (profile.role === 'owner' || profile.role === 'member');
      const validIndividual =
        portal === 'individual' &&
        profile.accountType === 'individual' &&
        profile.role === 'owner';

      if (!validSchool && !validIndividual) {
        return error(
          portal === 'school'
            ? 'هذا الحساب ليس حساب مدرسة. ادخل من البوابة المسجلة لحسابك.'
            : 'هذا الحساب ليس حسابًا فرديًا. ادخل من البوابة المسجلة لحسابك.',
          403
        );
      }

      const org = await getOrg(profile.orgId);
      if (!org) return error('تعذر العثور على بيانات الاشتراك', 404);
      await syncPlatformOrganization(org);

      return json({
        onboarded: true,
        portal,
        profile: {
          userId: profile.userId,
          email: profile.email,
          name: profile.name,
          orgId: profile.orgId,
          role: profile.role,
          accountType: profile.accountType,
        },
        org,
      });
    },
  ],

  'GET /api/platform/summary': [
    requireAuth(),
    async ctx => {
      const profile = await singleton<Profile>(
        `profile:${ctx.user!.userId}`
      );
      const configuredEmail = await getConfiguredPlatformAdminEmail();
      if (
        !profile ||
        profile.role !== 'platform_admin' ||
        profile.accountType !== 'platform' ||
        !configuredEmail ||
        norm(profile.email) !== configuredEmail ||
        norm(ctx.user?.email || '') !== configuredEmail
      ) {
        return error('غير مصرح بالدخول إلى إدارة المنصة', 403);
      }

      const { items } = await db.list<PlatformOrganization>(
        'platform-organizations',
        { limit: 200 }
      );
      const organizations = [...items].sort((a, b) =>
        b.lastSeenAt.localeCompare(a.lastSeenAt)
      );

      return json({
        organizations,
        counts: {
          total: organizations.length,
          schools: organizations.filter(item => item.type === 'school').length,
          individuals: organizations.filter(
            item => item.type === 'individual'
          ).length,
        },
      });
    },
  ],

  'GET /api/me': [
    requireAuth(),
    async ctx => {
      const email = norm(ctx.user?.email || '');
      const profile = await resolveProfile(
        ctx.user!.userId,
        email,
        ctx.user?.name
      );
      if (!profile)
        return json({ onboarded: false, email, name: ctx.user?.name || '' });
      const org = await getOrg(profile.orgId);
      return json({
        onboarded: true,
        profile: {
          userId: profile.userId,
          email: profile.email,
          name: profile.name,
          orgId: profile.orgId,
          role: profile.role,
          accountType: profile.accountType,
        },
        org,
      });
    },
  ],

  'POST /api/onboarding': [
    requireAuth(),
    async ctx => {
      const body = ctx.body as {
        accountType?: string;
        organizationName?: string;
        fullName?: string;
      };
      const existing = await singleton<Profile>(`profile:${ctx.user!.userId}`);
      if (existing) return error('الحساب مهيأ مسبقًا', 409);
      if (body.accountType !== 'school' && body.accountType !== 'individual') {
        return error('نوع الاشتراك غير صحيح', 400);
      }
      const email = norm(ctx.user!.email || '');
      if (!email) return error('يجب منح صلاحية البريد الإلكتروني', 400);

      const configuredAdminEmail = await getConfiguredPlatformAdminEmail();
      if (configuredAdminEmail && email === configuredAdminEmail) {
        return error(
          'هذا البريد مخصص لحساب مدير المنصة ولا يمكن استخدامه كاشتراك مدرسة أو فرد.',
          409
        );
      }

      const invitation = await singleton<Membership>(emailTable(email));
      if (
        body.accountType === 'individual' &&
        invitation &&
        invitation.status !== 'disabled'
      ) {
        return error(
          'هذا البريد مرتبط بدعوة مدرسة. ادخل من بوابة المدارس لإكمال الحساب.',
          409
        );
      }

      const fullName = (body.fullName || ctx.user!.name || email).trim();
      const organizationName =
        body.accountType === 'school'
          ? (body.organizationName || '').trim()
          : fullName;
      if (!organizationName) return error('اسم المدرسة مطلوب', 400);

      const orgId = randomUUID();
      const org: Organization = {
        orgId,
        type: body.accountType,
        name: organizationName,
        ownerUserId: ctx.user!.userId,
        ownerEmail: email,
        createdAt: iso(),
        storageProvider: 'onedrive',
        storageState: 'not_connected',
      };
      const profile: Profile = {
        userId: ctx.user!.userId,
        email,
        name: fullName,
        orgId,
        role: 'owner',
        accountType: body.accountType,
      };
      await saveSingleton(
        `org:${orgId}`,
        org as unknown as Record<string, unknown>
      );
      await saveSingleton(
        `profile:${profile.userId}`,
        profile as unknown as Record<string, unknown>
      );
      await syncPlatformOrganization(org);
      return json({ ok: true, profile, org }, 201);
    },
  ],

  'GET /api/members': [
    requireAuth(),
    async ctx => {
      const profile = await resolveProfile(
        ctx.user!.userId,
        ctx.user!.email,
        ctx.user!.name
      );
      if (
        !profile ||
        profile.role !== 'owner' ||
        profile.accountType !== 'school'
      )
        return error('غير مصرح', 403);
      const { items } = await db.list<Membership>(`members:${profile.orgId}`, {
        limit: 150,
      });
      return json({ members: items });
    },
  ],

  'POST /api/members': [
    requireAuth(),
    async ctx => {
      const profile = await resolveProfile(
        ctx.user!.userId,
        ctx.user!.email,
        ctx.user!.name
      );
      if (
        !profile ||
        profile.role !== 'owner' ||
        profile.accountType !== 'school'
      )
        return error('غير مصرح', 403);
      const body = ctx.body as { email?: string; name?: string };
      const email = norm(body.email || '');
      const name = (body.name || '').trim();
      if (!email.includes('@') || !name)
        return error('الاسم والبريد مطلوبان', 400);
      if (email === profile.email) return error('هذا بريد مالك الاشتراك', 400);
      const exists = await singleton<Membership>(emailTable(email));
      if (exists && exists.orgId !== profile.orgId)
        return error('البريد مرتبط بجهة أخرى', 409);

      if (exists && exists.orgId === profile.orgId) {
        return json({ ok: true, member: exists, alreadyExists: true });
      }

      const member: Membership = {
        orgId: profile.orgId,
        email,
        name,
        role: 'member',
        status: 'invited',
        invitedBy: profile.userId,
        invitedAt: iso(),
      };
      const [memberId] = await db.add(`members:${profile.orgId}`, [
        member as unknown as Record<string, unknown>,
      ]);
      if (!memberId) return error('تعذر إضافة المعلم', 500);
      member.memberRecordId = memberId;
      await saveSingleton(
        emailTable(email),
        member as unknown as Record<string, unknown>
      );
      return json({ ok: true, member: { ...member, id: memberId } }, 201);
    },
  ],


  'POST /api/members/import': [
    requireAuth(),
    async ctx => {
      const profile = await resolveProfile(
        ctx.user!.userId,
        ctx.user!.email,
        ctx.user!.name
      );
      if (
        !profile ||
        profile.role !== 'owner' ||
        profile.accountType !== 'school'
      ) {
        return error('إدارة المعلمين متاحة لمدير المدرسة فقط', 403);
      }

      const body = ctx.body as {
        members?: Array<{ name?: string; email?: string }>;
      };
      const input = body.members || [];
      if (!input.length)
        return error('لا توجد بيانات للاستيراد', 400);
      if (input.length > 150)
        return error('الحد الأقصى للاستيراد في العملية الواحدة 150 معلمًا', 400);

      const existingList = (
        await db.list<Membership>(`members:${profile.orgId}`, {
          limit: 200,
        })
      ).items;
      const existingByEmail = new Map(
        existingList.map(member => [norm(member.email), member])
      );
      const seen = new Set<string>();
      let added = 0;
      let updated = 0;
      let skipped = 0;
      const errors: Array<{ email: string; message: string }> = [];

      for (const item of input) {
        const email = norm(item.email || '');
        const name = (item.name || '').trim();

        if (!name || !email.includes('@')) {
          errors.push({
            email,
            message: 'الاسم أو البريد غير صحيح',
          });
          continue;
        }
        if (email === profile.email) {
          errors.push({
            email,
            message: 'هذا بريد مدير المدرسة',
          });
          continue;
        }
        if (seen.has(email)) {
          skipped += 1;
          continue;
        }
        seen.add(email);

        const current = existingByEmail.get(email);
        if (current) {
          if (current.name === name) {
            skipped += 1;
            continue;
          }

          const nextMember: Membership = {
            ...current,
            name,
          };
          const { id: _memberId, ...memberRecord } = nextMember as Membership & {
            id?: string;
          };
          const [memberUpdated] = await db.update(
            `members:${profile.orgId}`,
            [
              {
                id: current.id,
                record: memberRecord as unknown as Record<string, unknown>,
              },
            ]
          );
          if (!memberUpdated) {
            errors.push({ email, message: 'تعذر تحديث المعلم' });
            continue;
          }

          const emailIndex = await singleton<Membership>(emailTable(email));
          if (emailIndex) {
            const { id: _indexId, ...indexRecord } = nextMember as Membership & {
              id?: string;
            };
            await db.update(emailTable(email), [
              {
                id: emailIndex.id,
                record: indexRecord as unknown as Record<string, unknown>,
              },
            ]);
          }

          if (current.userId) {
            const userProfile = await singleton<Profile>(
              `profile:${current.userId}`
            );
            if (userProfile) {
              const { id: _profileId, ...profileRecord } = userProfile as Profile & {
                id?: string;
              };
              await db.update(`profile:${current.userId}`, [
                {
                  id: userProfile.id,
                  record: {
                    ...profileRecord,
                    name,
                  } as unknown as Record<string, unknown>,
                },
              ]);
            }
          }

          updated += 1;
          continue;
        }

        const conflict = await singleton<Membership>(emailTable(email));
        if (conflict && conflict.orgId !== profile.orgId) {
          errors.push({
            email,
            message: 'البريد مرتبط بمدرسة أخرى',
          });
          continue;
        }

        const member: Membership = {
          orgId: profile.orgId,
          email,
          name,
          role: 'member',
          status: 'invited',
          invitedBy: profile.userId,
          invitedAt: iso(),
        };
        const [memberId] = await db.add(
          `members:${profile.orgId}`,
          [member as unknown as Record<string, unknown>]
        );
        if (!memberId) {
          errors.push({ email, message: 'تعذر إضافة المعلم' });
          continue;
        }

        member.memberRecordId = memberId;
        await saveSingleton(
          emailTable(email),
          member as unknown as Record<string, unknown>
        );
        existingByEmail.set(email, { ...member, id: memberId });
        added += 1;
      }

      return json({ ok: true, added, updated, skipped, errors });
    },
  ],

  'PUT /api/members/:id': [
    requireAuth(),
    async ctx => {
      const profile = await resolveProfile(
        ctx.user!.userId,
        ctx.user!.email,
        ctx.user!.name
      );
      if (
        !profile ||
        profile.role !== 'owner' ||
        profile.accountType !== 'school'
      ) {
        return error('إدارة المعلمين متاحة لمدير المدرسة فقط', 403);
      }

      const [current] = await db.get<Membership>(
        `members:${profile.orgId}`,
        [ctx.params.id],
        { consistent: true }
      );
      if (!current) return error('المعلم غير موجود', 404);

      const body = ctx.body as { name?: string; email?: string };
      const name = (body.name || '').trim();
      const email = norm(body.email || '');
      if (!name || !email.includes('@'))
        return error('الاسم والبريد مطلوبان', 400);
      if (email === profile.email)
        return error('لا يمكن استخدام بريد مدير المدرسة', 400);

      const oldEmail = norm(current.email);
      const emailChanged = email !== oldEmail;

      if (emailChanged && current.status === 'active') {
        return error(
          'لا يمكن تغيير بريد معلم نشط. احذف الحساب وأعد إضافته بالبريد الصحيح.',
          409
        );
      }

      if (emailChanged) {
        const conflict = await singleton<Membership>(emailTable(email));
        if (conflict && conflict.orgId !== profile.orgId) {
          return error('البريد مرتبط بمدرسة أخرى', 409);
        }
        const sameSchool = (
          await db.list<Membership>(`members:${profile.orgId}`, {
            limit: 200,
          })
        ).items.find(
          item =>
            item.id !== ctx.params.id &&
            norm(item.email) === email
        );
        if (sameSchool)
          return error('البريد مستخدم لمعلم آخر في المدرسة', 409);
      }

      const next: Membership = {
        ...current,
        name,
        email,
        memberRecordId: ctx.params.id,
      };
      const [updatedOk] = await db.update(
        `members:${profile.orgId}`,
        [
          {
            id: ctx.params.id,
            record: next as unknown as Record<string, unknown>,
          },
        ]
      );
      if (!updatedOk) return error('تعذر تحديث المعلم', 500);

      if (emailChanged) {
        const oldIndex = await singleton<Membership>(emailTable(oldEmail));
        if (oldIndex) {
          await db.delete(emailTable(oldEmail), [oldIndex.id]);
        }
      }

      const nextIndex = await singleton<Membership>(emailTable(email));
      const { id: _removedId, ...indexRecord } = next as Membership & {
        id?: string;
      };
      if (nextIndex) {
        await db.update(emailTable(email), [
          {
            id: nextIndex.id,
            record: indexRecord as unknown as Record<string, unknown>,
          },
        ]);
      } else {
        await saveSingleton(
          emailTable(email),
          indexRecord as unknown as Record<string, unknown>
        );
      }

      if (current.userId) {
        const userProfile = await singleton<Profile>(
          `profile:${current.userId}`
        );
        if (userProfile) {
          const { id: _profileId, ...profileRecord } = userProfile as Profile & {
            id?: string;
          };
          await db.update(`profile:${current.userId}`, [
            {
              id: userProfile.id,
              record: {
                ...profileRecord,
                name,
              } as unknown as Record<string, unknown>,
            },
          ]);
        }
      }

      return json({ ok: true, member: { ...next, id: ctx.params.id } });
    },
  ],

  'DELETE /api/members/:id': [
    requireAuth(),
    async ctx => {
      const profile = await resolveProfile(
        ctx.user!.userId,
        ctx.user!.email,
        ctx.user!.name
      );
      if (
        !profile ||
        profile.role !== 'owner' ||
        profile.accountType !== 'school'
      ) {
        return error('إدارة المعلمين متاحة لمدير المدرسة فقط', 403);
      }

      const [current] = await db.get<Membership>(
        `members:${profile.orgId}`,
        [ctx.params.id],
        { consistent: true }
      );
      if (!current) return error('المعلم غير موجود', 404);

      const email = norm(current.email);
      const documents = (
        await db.list<DocumentSummary>(`docs:${profile.orgId}`, {
          limit: 200,
        })
      ).items;
      const blocking = documents.find(
        doc =>
          doc.status === 'awaiting_signatures' &&
          doc.signerEmails.includes(email)
      );
      if (blocking) {
        return error(
          `لا يمكن حذف المعلم لأنه مرتبط بمعاملة غير مكتملة (${blocking.code}). أكمل المعاملة أو عالج أطرافها أولًا.`,
          409
        );
      }

      const [deleted] = await db.delete(
        `members:${profile.orgId}`,
        [ctx.params.id]
      );
      if (!deleted) return error('تعذر حذف المعلم', 500);

      const emailIndex = await singleton<Membership>(emailTable(email));
      if (emailIndex) {
        await db.delete(emailTable(email), [emailIndex.id]);
      }

      if (current.userId) {
        const userProfile = await singleton<Profile>(
          `profile:${current.userId}`
        );
        if (
          userProfile &&
          userProfile.orgId === profile.orgId &&
          userProfile.role === 'member'
        ) {
          await db.delete(`profile:${current.userId}`, [
            userProfile.id,
          ]);
        }
      }

      return json({ ok: true });
    },
  ],

  'GET /api/documents': [
    requireAuth(),
    async ctx => {
      const profile = await resolveProfile(
        ctx.user!.userId,
        ctx.user!.email,
        ctx.user!.name
      );
      if (!profile) return error('أكمل إعداد الحساب', 403);
      const { items } = await db.list<DocumentSummary>(
        `docs:${profile.orgId}`,
        { limit: 200 }
      );
      const visible =
        profile.role === 'owner'
          ? items
          : items.filter(d => d.signerEmails.includes(norm(profile.email)));
      visible.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      return json({ documents: visible });
    },
  ],

  'POST /api/documents': [
    requireAuth(),
    async ctx => {
      const profile = await resolveProfile(
        ctx.user!.userId,
        ctx.user!.email,
        ctx.user!.name
      );
      if (!profile || profile.role !== 'owner')
        return error('إنشاء المعاملات متاح لمالك الاشتراك', 403);
      const body = ctx.body as {
        title?: string;
        category?: string;
        description?: string;
        dueDate?: string;
        fileName?: string;
        pdfBase64?: string;
        signers?: Array<{
          email: string;
          name: string;
          action: Signer['action'];
        }>;
      };
      const title = (body.title || '').trim();
      const pdfBase64 = body.pdfBase64 || '';
      const signersInput = body.signers || [];
      if (!title || !body.category || !body.fileName || !pdfBase64)
        return error('بيانات المستند غير مكتملة', 400);
      if (signersInput.length < 1)
        return error('حدد طرفًا واحدًا على الأقل', 400);

      const pdfBytes = Buffer.from(pdfBase64, 'base64');
      if (pdfBytes.length > 3 * 1024 * 1024)
        return error('الحد الحالي للملف 3 MB', 413);
      if (pdfBytes.subarray(0, 4).toString() !== '%PDF')
        return error('يجب رفع ملف PDF صحيح', 400);

      const members =
        profile.accountType === 'school'
          ? (
              await db.list<Membership>(`members:${profile.orgId}`, {
                limit: 150,
              })
            ).items
          : [];
      const allowed = new Map<string, string>();
      allowed.set(norm(profile.email), profile.name);
      members.forEach(m => allowed.set(norm(m.email), m.name));

      const signers: Signer[] = [];
      for (let index = 0; index < signersInput.length; index += 1) {
        const item = signersInput[index];
        const email = norm(item.email);
        if (!allowed.has(email))
          return error(`الموقّع ${email} غير تابع للاشتراك`, 400);
        if (!['sign', 'approve', 'acknowledge'].includes(item.action))
          return error('نوع الإجراء غير صحيح', 400);
        signers.push({
          email,
          name: item.name || allowed.get(email) || email,
          action: item.action,
          order: index + 1,
          status: 'pending',
        });
      }

      const docId = randomUUID();
      const code = await newCode();
      const verificationToken = randomBytes(18).toString('hex');
      const basePath = `documents/${profile.orgId}/${docId}`;
      const originalPath = `${basePath}/original.pdf`;
      const workingPath = `${basePath}/working.pdf`;
      const finalPath = `${basePath}/signed-final.pdf`;
      const [originalOk, workingOk] = await storage.write([
        {
          path: originalPath,
          content: pdfBase64,
          contentType: 'application/pdf',
        },
        {
          path: workingPath,
          content: pdfBase64,
          contentType: 'application/pdf',
        },
      ]);
      if (!originalOk || !workingOk) return error('تعذر حفظ نسخة العمل', 500);

      const draft: DocumentRecord = {
        docId,
        orgId: profile.orgId,
        code,
        title,
        category: body.category,
        description: (body.description || '').trim(),
        dueDate: body.dueDate || '',
        fileName: body.fileName,
        createdAt: iso(),
        createdBy: profile.userId,
        status: 'awaiting_signatures',
        signers,
        originalPath,
        workingPath,
        finalPath,
        originalHash: hash(pdfBytes),
        workingHash: hash(pdfBytes),
        verificationToken,
        verificationTokenHash: hash(verificationToken),
        summaryRecordId: '',
        storageState: 'platform_temporary',
      };

      const [summaryRecordId] = await db.add(`docs:${profile.orgId}`, [
        summarize(draft) as unknown as Record<string, unknown>,
      ]);
      if (!summaryRecordId) return error('تعذر إنشاء فهرس المستند', 500);
      draft.summaryRecordId = summaryRecordId;
      await saveSingleton(
        `doc:${docId}`,
        draft as unknown as Record<string, unknown>
      );
      await saveSingleton(`verify-code:${hash(code)}`, {
        docId,
        tokenHash: draft.verificationTokenHash,
      });
      await audit(
        docId,
        profile.orgId,
        profile.email,
        'created',
        'تم إنشاء المعاملة وإرسالها لمسار التوقيع'
      );
      return json({ ok: true, document: draft }, 201);
    },
  ],

  'GET /api/documents/:id': [
    requireAuth(),
    async ctx => {
      const profile = await resolveProfile(
        ctx.user!.userId,
        ctx.user!.email,
        ctx.user!.name
      );
      if (!profile) return error('غير مصرح', 403);
      const doc = await singleton<DocumentRecord>(`doc:${ctx.params.id}`);
      if (!doc || !(await canAccess(profile, doc)))
        return error('المستند غير موجود', 404);
      const path =
        doc.status === 'completed' ? doc.finalPath : doc.workingPath;
      const [signed] = await storage.url([path]);
      let pageCount = 1;
      let pageSizes: Array<{ width: number; height: number }> = [];
      const [storedPdf] = await storage.read([path]);
      if (storedPdf?.content) {
        try {
          const pdf = await PDFDocument.load(
            Buffer.from(storedPdf.content, 'base64')
          );
          const pages = pdf.getPages();
          pageCount = Math.max(1, pages.length);
          pageSizes = pages.map(page => ({
            width: page.getWidth(),
            height: page.getHeight(),
          }));
        } catch {
          pageCount = 1;
          pageSizes = [{ width: 595, height: 842 }];
        }
      }
      const nextSigner = doc.signers
        .filter(s => s.status === 'pending')
        .sort((a, b) => a.order - b.order)[0];
      return json({
        document: doc,
        fileUrl: signed?.url || '',
        nextSignerEmail: nextSigner?.email || null,
        pageCount,
        pageSizes,
      });
    },
  ],

  'GET /api/documents/:id/pdf-source': [
    requireAuth(),
    async ctx => {
      const profile = await resolveProfile(
        ctx.user!.userId,
        ctx.user!.email,
        ctx.user!.name
      );
      if (!profile) return error('غير مصرح', 403);
      const doc = await singleton<DocumentRecord>(
        `doc:${ctx.params.id}`
      );
      if (!doc || !(await canAccess(profile, doc)))
        return error('المستند غير موجود', 404);

      const pending = doc.signers
        .filter(s => s.status === 'pending')
        .sort((a, b) => a.order - b.order);
      const next = pending[0];
      if (
        !next ||
        next.action !== 'sign' ||
        norm(next.email) !== norm(profile.email)
      ) {
        return error('عرض محرر التوقيع متاح للموقّع الحالي فقط', 403);
      }

      const [working] = await storage.read([doc.workingPath]);
      if (!working?.content)
        return error('تعذر قراءة نسخة العمل', 500);

      return json({ pdfBase64: working.content });
    },
  ],

  'GET /api/documents/:id/audit': [
    requireAuth(),
    async ctx => {
      const profile = await resolveProfile(
        ctx.user!.userId,
        ctx.user!.email,
        ctx.user!.name
      );
      if (!profile) return error('غير مصرح', 403);
      const doc = await singleton<DocumentRecord>(`doc:${ctx.params.id}`);
      if (!doc || !(await canAccess(profile, doc)))
        return error('المستند غير موجود', 404);
      const { items } = await db.list<Record<string, unknown>>(
        `audit:${doc.docId}`,
        { limit: 200 }
      );
      items.sort((a, b) => String(a.at).localeCompare(String(b.at)));
      return json({ audit: items });
    },
  ],

  'POST /api/documents/:id/preview-signature': [
    requireAuth(),
    async ctx => {
      const profile = await resolveProfile(
        ctx.user!.userId,
        ctx.user!.email,
        ctx.user!.name
      );
      if (!profile) return error('غير مصرح', 403);
      const doc = await singleton<DocumentRecord>(
        `doc:${ctx.params.id}`
      );
      if (!doc || !(await canAccess(profile, doc)))
        return error('المستند غير موجود', 404);

      const pending = doc.signers
        .filter(s => s.status === 'pending')
        .sort((a, b) => a.order - b.order);
      const next = pending[0];
      if (!next || norm(next.email) !== norm(profile.email))
        return error('ليس دورك الحالي للتوقيع', 409);
      if (next.action !== 'sign')
        return error('المعاينة متاحة للتوقيع فقط', 400);

      const [working] = await storage.read([doc.workingPath]);
      if (!working?.content)
        return error('تعذر قراءة نسخة العمل', 500);

      try {
        const stamped = await stampSignature(
          working.content,
          ctx.body as SignatureRequest
        );
        const previewPath =
          `documents/${doc.orgId}/${doc.docId}/preview-${hash(profile.userId).slice(0, 12)}.pdf`;
        const [ok] = await storage.write([
          {
            path: previewPath,
            content: stamped.pdfBase64,
            contentType: 'application/pdf',
          },
        ]);
        if (!ok)
          return error('تعذر إنشاء نسخة المعاينة', 500);
        const [signed] = await storage.url([previewPath]);
        return json({
          ok: true,
          previewUrl: signed?.url || '',
        });
      } catch (errValue) {
        return signatureErrorResponse(
          errValue instanceof Error
            ? errValue.message
            : 'UNKNOWN'
        );
      }
    },
  ],

  'POST /api/documents/:id/act': [
    requireAuth(),
    async ctx => {
      const profile = await resolveProfile(
        ctx.user!.userId,
        ctx.user!.email,
        ctx.user!.name
      );
      if (!profile) return error('غير مصرح', 403);
      const docRow = await singleton<DocumentRecord>(`doc:${ctx.params.id}`);
      if (!docRow || !(await canAccess(profile, docRow)))
        return error('المستند غير موجود', 404);
      const doc: DocumentRecord = { ...docRow };
      const pending = doc.signers
        .filter(s => s.status === 'pending')
        .sort((a, b) => a.order - b.order);
      const next = pending[0];
      if (!next) return error('المعاملة مكتملة بالفعل', 409);
      if (norm(next.email) !== norm(profile.email))
        return error('الدور الحالي لموقّع آخر', 409);

      const body = ctx.body as SignatureRequest;
      let nextPdf = '';
      let signatureAudit = '';
      const [working] = await storage.read([doc.workingPath]);
      if (!working?.content)
        return error('تعذر قراءة نسخة العمل', 500);
      nextPdf = working.content;

      if (next.action === 'sign') {
        try {
          const stamped = await stampSignature(
            working.content,
            body
          );
          nextPdf = stamped.pdfBase64;
          signatureAudit = stamped.auditDetail;
        } catch (errValue) {
          return signatureErrorResponse(
            errValue instanceof Error
              ? errValue.message
              : 'UNKNOWN'
          );
        }
      }

      doc.signers = doc.signers.map(s =>
        norm(s.email) === norm(profile.email) && s.status === 'pending'
          ? {
              ...s,
              status: 'completed',
              actedAt: iso(),
              userId: profile.userId,
            }
          : s
      );
      doc.workingHash = hash(Buffer.from(nextPdf, 'base64'));
      const [workingOk] = await storage.write([
        {
          path: doc.workingPath,
          content: nextPdf,
          contentType: 'application/pdf',
        },
      ]);
      if (!workingOk) return error('تعذر حفظ التوقيع', 500);

      const completed = doc.signers.every(s => s.status === 'completed');
      if (completed) {
        const [finalOk] = await storage.write([
          {
            path: doc.finalPath,
            content: nextPdf,
            contentType: 'application/pdf',
          },
        ]);
        if (!finalOk) return error('تعذر إنشاء النسخة النهائية', 500);
        doc.status = 'completed';
        doc.finalHash = doc.workingHash;
        doc.completedAt = iso();
        doc.storageState = 'awaiting_subscriber_storage';
      }

      const { id: dbId } = docRow;
      const { id: _discard, ...record } = doc as DocumentRecord & {
        id?: string;
      };
      await db.update(`doc:${doc.docId}`, [
        { id: dbId, record: record as unknown as Record<string, unknown> },
      ]);
      await updateSummary(doc);
      const event =
        next.action === 'sign'
          ? 'signed'
          : next.action === 'approve'
            ? 'approved'
            : 'acknowledged';
      await audit(
        doc.docId,
        doc.orgId,
        profile.email,
        event,
        (completed
          ? 'تم الإجراء واكتملت المعاملة'
          : 'تم الإجراء وانتقلت المعاملة للطرف التالي') + signatureAudit
      );
      return json({ ok: true, completed, document: doc });
    },
  ],

  'GET /api/verify': [
    async ctx => {
      const code = (ctx.query.code || '').trim().toUpperCase();
      const token = (ctx.query.token || '').trim();
      if (!code || !token) return error('أدخل رقم المستند ورمز التحقق', 400);
      const index = await singleton<{ docId: string; tokenHash: string }>(
        `verify-code:${hash(code)}`
      );
      if (!index || index.tokenHash !== hash(token))
        return error('بيانات التحقق غير صحيحة', 404);
      const doc = await singleton<DocumentRecord>(`doc:${index.docId}`);
      if (!doc) return error('المستند غير موجود', 404);
      return json({
        verified: true,
        document: {
          code: doc.code,
          title: doc.title,
          category: doc.category,
          status: doc.status,
          createdAt: doc.createdAt,
          completedAt: doc.completedAt || null,
          originalHash: doc.originalHash,
          finalHash: doc.finalHash || null,
          signers: doc.signers.map(s => ({
            name: s.name,
            action: s.action,
            order: s.order,
            status: s.status,
            actedAt: s.actedAt || null,
          })),
        },
      });
    },
  ],

  'GET /api/storage-connection': [
    requireAuth(),
    async ctx => {
      const profile = await resolveProfile(
        ctx.user!.userId,
        ctx.user!.email,
        ctx.user!.name
      );
      if (!profile) return error('غير مصرح', 403);
      return json({
        provider: 'onedrive',
        state: 'requires_microsoft_app_registration',
        targetPattern: 'حذام / السنة / نوع المستند / رقم المعاملة',
        platformStorage: 'temporary_working_copy',
        note: 'الأرشفة في OneDrive ستفعل بعد تسجيل تطبيق Microsoft Entra وربط Graph.',
      });
    },
  ],
});

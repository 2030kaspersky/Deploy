import { api } from '@appdeploy/client';
import * as XLSX from 'xlsx';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  Pencil,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';

type Member = {
  id: string;
  email: string;
  name: string;
  status: 'invited' | 'active' | 'disabled';
};

type ImportRow = {
  row: number;
  name: string;
  email: string;
  state: 'valid' | 'duplicate' | 'invalid';
  message: string;
};

type Props = {
  members: Member[];
  onChanged: () => Promise<void>;
};

const normalizeHeader = (value: unknown) =>
  String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s_\-]+/g, '');

const nameHeaders = new Set([
  'الاسم',
  'اسمالمعلم',
  'اسمالمعلمة',
  'الاسمالكامل',
  'name',
  'fullname',
  'teachername',
]);

const emailHeaders = new Set([
  'البريد',
  'البريدالإلكتروني',
  'البريدالالكتروني',
  'الايميل',
  'الإيميل',
  'email',
  'emailaddress',
]);

const validEmail = (value: string) =>
  /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);

export function MemberManagement({ members, onChanged }: Props) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [form, setForm] = useState({ name: '', email: '' });
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState<Member | null>(null);
  const [editForm, setEditForm] = useState({ name: '', email: '' });
  const [deleting, setDeleting] = useState<Member | null>(null);
  const [importRows, setImportRows] = useState<ImportRow[]>([]);
  const [importName, setImportName] = useState('');
  const [showImport, setShowImport] = useState(false);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return members;
    return members.filter(
      member =>
        member.name.toLowerCase().includes(q) ||
        member.email.toLowerCase().includes(q)
    );
  }, [members, query]);

  const validRows = importRows.filter(row => row.state === 'valid');
  const duplicateRows = importRows.filter(
    row => row.state === 'duplicate'
  );
  const invalidRows = importRows.filter(row => row.state === 'invalid');

  const add = async () => {
    setBusy(true);
    setNotice('');
    try {
      const res = await api.post('/api/members', form);
      setNotice(
        res.data.alreadyExists
          ? 'المعلم موجود مسبقًا.'
          : 'تمت إضافة المعلم. سيُفعّل تلقائيًا عند تسجيل الدخول بنفس البريد.'
      );
      setForm({ name: '', email: '' });
      await onChanged();
    } catch (err: unknown) {
      setNotice(
        err instanceof Error ? err.message : 'تعذر إضافة المعلم'
      );
    } finally {
      setBusy(false);
    }
  };

  const downloadTemplate = () => {
    const sheet = XLSX.utils.aoa_to_sheet([
      ['الاسم', 'البريد الإلكتروني'],
      ['مثال: محمد أحمد', 'teacher@example.com'],
    ]);
    sheet['!cols'] = [{ wch: 28 }, { wch: 36 }];
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, sheet, 'المعلمون');
    XLSX.writeFile(workbook, 'قالب-استيراد-معلمي-حذام.xlsx');
  };

  const readExcel = async (file?: File) => {
    if (!file) return;
    setNotice('');
    if (!/\.(xlsx|xls)$/i.test(file.name)) {
      setNotice('يرجى اختيار ملف Excel بصيغة XLSX أو XLS.');
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setNotice('حجم ملف Excel يجب ألا يتجاوز 5 MB.');
      return;
    }

    try {
      const buffer = await file.arrayBuffer();
      const workbook = XLSX.read(buffer, { type: 'array' });
      const firstSheet = workbook.Sheets[workbook.SheetNames[0]];
      if (!firstSheet) throw new Error('لا توجد ورقة بيانات في الملف');

      const grid = XLSX.utils.sheet_to_json<unknown[]>(firstSheet, {
        header: 1,
        defval: '',
        raw: false,
      });

      if (!grid.length) throw new Error('ملف Excel فارغ');

      const headers = (grid[0] || []).map(normalizeHeader);
      const nameIndex = headers.findIndex(header =>
        nameHeaders.has(header)
      );
      const emailIndex = headers.findIndex(header =>
        emailHeaders.has(header)
      );

      if (nameIndex < 0 || emailIndex < 0) {
        throw new Error(
          'يجب أن يحتوي الملف على عمود الاسم وعمود البريد الإلكتروني.'
        );
      }

      const seen = new Set<string>();
      const rows: ImportRow[] = [];

      for (let index = 1; index < grid.length; index += 1) {
        const row = grid[index] || [];
        const name = String(row[nameIndex] ?? '').trim();
        const email = String(row[emailIndex] ?? '')
          .trim()
          .toLowerCase();

        if (!name && !email) continue;

        if (!name || !validEmail(email)) {
          rows.push({
            row: index + 1,
            name,
            email,
            state: 'invalid',
            message: !name
              ? 'الاسم مفقود'
              : 'البريد الإلكتروني غير صحيح',
          });
          continue;
        }

        if (seen.has(email)) {
          rows.push({
            row: index + 1,
            name,
            email,
            state: 'duplicate',
            message: 'بريد مكرر داخل الملف',
          });
          continue;
        }

        seen.add(email);
        rows.push({
          row: index + 1,
          name,
          email,
          state: 'valid',
          message: members.some(
            member => member.email.toLowerCase() === email
          )
            ? 'موجود وسيتم تحديث الاسم عند الحاجة'
            : 'جاهز للإضافة',
        });
      }

      setImportRows(rows);
      setImportName(file.name);
      setShowImport(true);
    } catch (err: unknown) {
      setImportRows([]);
      setShowImport(false);
      setNotice(
        err instanceof Error ? err.message : 'تعذر قراءة ملف Excel'
      );
    } finally {
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const importExcel = async () => {
    const rows = validRows.map(({ name, email }) => ({ name, email }));
    if (!rows.length) {
      setNotice('لا توجد صفوف صحيحة للاستيراد.');
      return;
    }

    setBusy(true);
    setNotice('');
    try {
      const res = await api.post('/api/members/import', { members: rows });
      const result = res.data as {
        added: number;
        updated: number;
        skipped: number;
        errors: Array<{ email: string; message: string }>;
      };
      const errorPart = result.errors.length
        ? `، وتعذر استيراد ${result.errors.length}`
        : '';
      setNotice(
        `تمت العملية: ${result.added} إضافة، ${result.updated} تحديث، ${result.skipped} دون تغيير${errorPart}.`
      );
      setShowImport(false);
      setImportRows([]);
      setImportName('');
      await onChanged();
    } catch (err: unknown) {
      setNotice(
        err instanceof Error ? err.message : 'تعذر استيراد المعلمين'
      );
    } finally {
      setBusy(false);
    }
  };

  const startEdit = (member: Member) => {
    setEditing(member);
    setEditForm({ name: member.name, email: member.email });
    setNotice('');
  };

  const saveEdit = async () => {
    if (!editing) return;
    setBusy(true);
    setNotice('');
    try {
      await api.put(`/api/members/${editing.id}`, editForm);
      setEditing(null);
      setNotice('تم تحديث بيانات المعلم.');
      await onChanged();
    } catch (err: unknown) {
      setNotice(
        err instanceof Error ? err.message : 'تعذر تعديل بيانات المعلم'
      );
    } finally {
      setBusy(false);
    }
  };

  const confirmDelete = async () => {
    if (!deleting) return;
    setBusy(true);
    setNotice('');
    try {
      await api.delete(`/api/members/${deleting.id}`);
      setDeleting(null);
      setNotice('تم حذف المعلم من حساب المدرسة.');
      await onChanged();
    } catch (err: unknown) {
      setNotice(
        err instanceof Error ? err.message : 'تعذر حذف المعلم'
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="member-management">
      <div className="member-management-head">
        <div>
          <span className="eyebrow">إدارة المعلمين</span>
          <h1>المعلمون وحساباتهم</h1>
          <p>
            أضف معلمًا يدويًا أو استورد قائمة كاملة من Excel، ثم عدّل
            البيانات أو احذف الحسابات عند الحاجة.
          </p>
        </div>
        <div className="member-head-actions">
          <button
            type="button"
            className="btn btn-ghost"
            onClick={downloadTemplate}
          >
            <Download size={17} />
            تحميل قالب Excel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => fileRef.current?.click()}
          >
            <Upload size={17} />
            رفع ملف Excel
          </button>
          <input
            ref={fileRef}
            type="file"
            accept=".xlsx,.xls"
            hidden
            onChange={event => readExcel(event.target.files?.[0])}
          />
        </div>
      </div>

      <div className="member-management-grid">
        <section className="card member-add-card">
          <span className="eyebrow">إضافة فردية</span>
          <h2>إضافة معلم</h2>
          <div className="form-stack">
            <label>
              اسم المعلم
              <input
                value={form.name}
                onChange={event =>
                  setForm({ ...form, name: event.target.value })
                }
              />
            </label>
            <label>
              البريد الإلكتروني
              <input
                type="email"
                dir="ltr"
                value={form.email}
                onChange={event =>
                  setForm({ ...form, email: event.target.value })
                }
              />
            </label>
            <button
              className="btn btn-primary"
              disabled={busy || !form.name || !form.email}
              onClick={add}
            >
              {busy ? 'جارٍ الحفظ…' : 'إضافة المعلم'}
            </button>
          </div>
        </section>

        <section className="card member-roster-card">
          <div className="member-roster-head">
            <div>
              <span className="eyebrow">قائمة المدرسة</span>
              <h2>المعلمون <b>{members.length}</b></h2>
            </div>
            <label className="member-search">
              <Search size={16} />
              <input
                value={query}
                onChange={event => setQuery(event.target.value)}
                placeholder="بحث بالاسم أو البريد"
              />
            </label>
          </div>

          <div className="member-table-wrap">
            <table className="member-admin-table">
              <thead>
                <tr>
                  <th>المعلم</th>
                  <th>البريد الإلكتروني</th>
                  <th>الحالة</th>
                  <th>الإجراءات</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map(member => (
                  <tr key={member.id}>
                    <td>
                      <div className="member-name-cell">
                        <div className="avatar small">
                          {member.name.slice(0, 1)}
                        </div>
                        <strong>{member.name}</strong>
                      </div>
                    </td>
                    <td dir="ltr">{member.email}</td>
                    <td>
                      <span
                        className={
                          member.status === 'active'
                            ? 'member-state active'
                            : member.status === 'disabled'
                              ? 'member-state disabled'
                              : 'member-state'
                        }
                      >
                        {member.status === 'active'
                          ? 'نشط'
                          : member.status === 'disabled'
                            ? 'معطل'
                            : 'بانتظار الدخول'}
                      </span>
                    </td>
                    <td>
                      <div className="member-row-actions">
                        <button
                          className="icon-action"
                          title="تعديل"
                          onClick={() => startEdit(member)}
                        >
                          <Pencil size={15} />
                        </button>
                        <button
                          className="icon-action danger"
                          title="حذف"
                          onClick={() => setDeleting(member)}
                        >
                          <Trash2 size={15} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>

            {!filtered.length && (
              <div className="empty compact">
                {query
                  ? 'لا توجد نتائج مطابقة للبحث.'
                  : 'لم تتم إضافة معلمين بعد.'}
              </div>
            )}
          </div>
        </section>
      </div>

      {notice && (
        <div className="notice member-management-notice">{notice}</div>
      )}

      {showImport && (
        <div className="modal-backdrop">
          <section className="card modal member-import-modal">
            <div className="member-import-head">
              <div>
                <span className="eyebrow">معاينة قبل الاستيراد</span>
                <h2>{importName}</h2>
              </div>
              <button
                className="icon-action"
                onClick={() => setShowImport(false)}
              >
                <X size={18} />
              </button>
            </div>

            <div className="import-stats">
              <div className="valid">
                <CheckCircle2 size={18} />
                <span>جاهزة</span>
                <strong>{validRows.length}</strong>
              </div>
              <div className="duplicate">
                <FileSpreadsheet size={18} />
                <span>مكررة</span>
                <strong>{duplicateRows.length}</strong>
              </div>
              <div className="invalid">
                <AlertTriangle size={18} />
                <span>غير صالحة</span>
                <strong>{invalidRows.length}</strong>
              </div>
            </div>

            <div className="import-preview-wrap">
              <table className="member-admin-table import-preview-table">
                <thead>
                  <tr>
                    <th>الصف</th>
                    <th>الاسم</th>
                    <th>البريد الإلكتروني</th>
                    <th>النتيجة</th>
                  </tr>
                </thead>
                <tbody>
                  {importRows.map(row => (
                    <tr key={`${row.row}-${row.email}`}>
                      <td>{row.row}</td>
                      <td>{row.name || '—'}</td>
                      <td dir="ltr">{row.email || '—'}</td>
                      <td>
                        <span className={`import-state ${row.state}`}>
                          {row.message}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="member-import-footer">
              <span>
                سيتم استيراد الصفوف الصحيحة فقط. الصفوف المكررة داخل
                الملف وغير الصالحة لن تُحفظ.
              </span>
              <button
                className="btn btn-primary"
                disabled={busy || !validRows.length}
                onClick={importExcel}
              >
                {busy
                  ? 'جارٍ الاستيراد…'
                  : `استيراد ${validRows.length} معلم`}
              </button>
            </div>
          </section>
        </div>
      )}

      {editing && (
        <div className="modal-backdrop">
          <section className="card modal member-edit-modal">
            <div className="member-import-head">
              <div>
                <span className="eyebrow">تعديل المعلم</span>
                <h2>{editing.name}</h2>
              </div>
              <button
                className="icon-action"
                onClick={() => setEditing(null)}
              >
                <X size={18} />
              </button>
            </div>

            <div className="form-stack">
              <label>
                الاسم
                <input
                  value={editForm.name}
                  onChange={event =>
                    setEditForm({
                      ...editForm,
                      name: event.target.value,
                    })
                  }
                />
              </label>
              <label>
                البريد الإلكتروني
                <input
                  type="email"
                  dir="ltr"
                  value={editForm.email}
                  disabled={editing.status === 'active'}
                  onChange={event =>
                    setEditForm({
                      ...editForm,
                      email: event.target.value,
                    })
                  }
                />
                {editing.status === 'active' && (
                  <small>
                    لا يمكن تغيير بريد حساب نشط حتى لا ينفصل عن هوية
                    تسجيل الدخول. يمكن تعديل الاسم أو حذف الحساب وإعادة
                    إضافته بالبريد الصحيح.
                  </small>
                )}
              </label>
            </div>

            <div className="member-modal-actions">
              <button
                className="btn btn-ghost"
                onClick={() => setEditing(null)}
              >
                إلغاء
              </button>
              <button
                className="btn btn-primary"
                disabled={
                  busy || !editForm.name || !validEmail(editForm.email)
                }
                onClick={saveEdit}
              >
                {busy ? 'جارٍ الحفظ…' : 'حفظ التعديلات'}
              </button>
            </div>
          </section>
        </div>
      )}

      {deleting && (
        <div className="modal-backdrop">
          <section className="card modal member-delete-modal">
            <div className="delete-icon">
              <Trash2 size={22} />
            </div>
            <h2>حذف المعلم؟</h2>
            <p>
              سيتم حذف <strong>{deleting.name}</strong> من حساب المدرسة
              وإلغاء وصوله إلى مساحة المدرسة. لن يسمح الحذف إذا كان
              مرتبطًا بمعاملة غير مكتملة.
            </p>
            <div className="member-modal-actions">
              <button
                className="btn btn-ghost"
                onClick={() => setDeleting(null)}
              >
                إلغاء
              </button>
              <button
                className="btn btn-danger"
                disabled={busy}
                onClick={confirmDelete}
              >
                {busy ? 'جارٍ الحذف…' : 'تأكيد الحذف'}
              </button>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}

import { api } from '@appdeploy/client';
import {
  Building2,
  LayoutDashboard,
  LogOut,
  Search,
  ShieldCheck,
  UserRound,
  Users,
} from 'lucide-react';

type Props = {
  profile: { email: string; name: string };
  onSignOut: () => Promise<void>;
};

type PlatformOrganization = {
  id: string;
  orgId: string;
  type: 'school' | 'individual';
  name: string;
  ownerEmail: string;
  createdAt: string;
  lastSeenAt: string;
};

type Summary = {
  organizations: PlatformOrganization[];
  counts: { total: number; schools: number; individuals: number };
};

const formatDate = (value?: string) =>
  value
    ? new Intl.DateTimeFormat('ar-SA', {
        dateStyle: 'medium',
        timeStyle: 'short',
      }).format(new Date(value))
    : '—';

function Brand() {
  return (
    <div className="brand">
      <div className="brand-mark">ح</div>
      <div>
        <strong>حذام</strong>
        <small>HADHAM</small>
      </div>
    </div>
  );
}

export function PlatformAdminDashboard({ profile, onSignOut }: Props) {
  const [summary, setSummary] = useState<Summary | null>(null);
  const [query, setQuery] = useState('');
  const [type, setType] =
    useState<'all' | 'school' | 'individual'>('all');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    api
      .get('/api/platform/summary')
      .then(res => setSummary(res.data as Summary))
      .catch((err: unknown) =>
        setNotice(
          err instanceof Error
            ? err.message
            : 'تعذر تحميل بيانات مدير المنصة'
        )
      );
  }, []);

  const organizations = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    return (summary?.organizations || []).filter(item => {
      const matchesType = type === 'all' || item.type === type;
      const matchesQuery =
        !normalized ||
        item.name.toLowerCase().includes(normalized) ||
        item.ownerEmail.toLowerCase().includes(normalized);
      return matchesType && matchesQuery;
    });
  }, [summary, query, type]);

  return (
    <div className="platform-shell">
      <aside className="platform-sidebar">
        <Brand />
        <div className="platform-role-card">
          <ShieldCheck size={20} />
          <div>
            <strong>مدير المنصة</strong>
            <span>{profile.name || profile.email}</span>
          </div>
        </div>
        <nav>
          <button className="platform-nav active">
            <LayoutDashboard size={18} />
            لوحة المنصة
          </button>
        </nav>
        <button
          className="platform-nav platform-signout"
          onClick={onSignOut}
        >
          <LogOut size={18} />
          تسجيل الخروج
        </button>
      </aside>

      <main className="platform-main">
        <header className="platform-head">
          <div>
            <span className="eyebrow">الإدارة المركزية · حذام</span>
            <h1>لوحة مدير المنصة</h1>
            <p>
              إدارة المشتركين ومتابعة المنصة دون الدخول إلى مستندات
              أو معاملات الجهات.
            </p>
          </div>
          <div className="platform-admin-badge">
            <ShieldCheck size={18} />
            صلاحية مدير المنصة
          </div>
        </header>

        <div className="platform-metrics">
          <section>
            <span>إجمالي المشتركين</span>
            <strong>{summary?.counts.total ?? '—'}</strong>
            <Users />
          </section>
          <section>
            <span>المدارس</span>
            <strong>{summary?.counts.schools ?? '—'}</strong>
            <Building2 />
          </section>
          <section>
            <span>الأفراد</span>
            <strong>{summary?.counts.individuals ?? '—'}</strong>
            <UserRound />
          </section>
        </div>

        <section className="card platform-subscriber-card">
          <div className="platform-section-head">
            <div>
              <span className="eyebrow">المشتركون</span>
              <h2>الحسابات المسجلة</h2>
            </div>
            <div className="platform-filter-row">
              <label className="platform-search">
                <Search size={16} />
                <input
                  value={query}
                  onChange={event => setQuery(event.target.value)}
                  placeholder="بحث بالاسم أو البريد"
                />
              </label>
              <select
                value={type}
                onChange={event =>
                  setType(
                    event.target.value as
                      | 'all'
                      | 'school'
                      | 'individual'
                  )
                }
              >
                <option value="all">جميع الحسابات</option>
                <option value="school">المدارس</option>
                <option value="individual">الأفراد</option>
              </select>
            </div>
          </div>

          {notice && <div className="notice error">{notice}</div>}

          <div className="platform-table-wrap">
            <table className="platform-table">
              <thead>
                <tr>
                  <th>الجهة / المشترك</th>
                  <th>نوع الحساب</th>
                  <th>بريد المالك</th>
                  <th>تاريخ التسجيل</th>
                  <th>آخر دخول معروف</th>
                </tr>
              </thead>
              <tbody>
                {organizations.map(item => (
                  <tr key={item.orgId}>
                    <td><strong>{item.name}</strong></td>
                    <td>
                      <span
                        className={
                          item.type === 'school'
                            ? 'platform-type school'
                            : 'platform-type individual'
                        }
                      >
                        {item.type === 'school' ? 'مدرسة' : 'فردي'}
                      </span>
                    </td>
                    <td dir="ltr">{item.ownerEmail}</td>
                    <td>{formatDate(item.createdAt)}</td>
                    <td>{formatDate(item.lastSeenAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>

            {!organizations.length && (
              <div className="platform-empty">
                لا توجد حسابات مطابقة حاليًا. تظهر الجهات هنا بعد
                دخولها إلى حذام.
              </div>
            )}
          </div>
        </section>

        <div className="platform-isolation-note">
          <ShieldCheck size={18} />
          <div>
            <strong>فصل الصلاحيات مفعل</strong>
            <span>
              مدير المنصة لا يستخدم لوحة المدرسة أو الفرد ولا يصل
              إلى مستنداتهم من هذه الواجهة.
            </span>
          </div>
        </div>
      </main>
    </div>
  );
}

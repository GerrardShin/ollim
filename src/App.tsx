import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import {
  CalendarDays, ChartNoAxesColumn, ChevronsUpDown, FileText, Inbox, LayoutDashboard, Link2, LogOut, Menu, Monitor, Moon,
  Plug, Plus, Settings, Sparkles, Sun, Target, X,
} from 'lucide-react'
import { NavLink, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import type { AppState, Brand, InboxList } from '../server/types.ts'
import { BrandContext, request, saveBrandId, savedBrandId, useApi, useBrand } from './lib.ts'
import { applyTheme, savedTheme } from './theme.ts'
import type { Theme } from './theme.ts'
import { ConfirmHost, Empty, Pending, Toasts } from './ui.tsx'
import { AiPage } from './pages/Ai.tsx'
import { AnalyticsPage } from './pages/Analytics.tsx'
import { AgreeTerms, ChangePassword, FirstBrand, Login, Setup, SignUp } from './pages/Auth.tsx'
import { CompetitorsPage } from './pages/Competitors.tsx'
import { ConnectionsPage } from './pages/Connections.tsx'
import { DashboardPage } from './pages/Dashboard.tsx'
import { InboxPage } from './pages/Inbox.tsx'
import { LinksPage } from './pages/Links.tsx'
import { PlannerPage } from './pages/Planner.tsx'
import { ReportViewPage, ReportsPage } from './pages/Reports.tsx'
import { SettingsPage } from './pages/Settings.tsx'

export function App() {
  const { data: state, error, refetch } = useApi<AppState>('/state')
  return (
    <>
      {!state ? (
        <div className="gate">
          <Pending error={error} retry={refetch} />
        </div>
      ) : state.setupNeeded ? (
        <Setup state={state} />
      ) : !state.user ? (
        state.pending_signup ? <SignUp state={state} /> : <Login state={state} />
      ) : state.user.must_change_password ? (
        <ChangePassword state={state} />
      ) : state.user.needs_terms ? (
        <AgreeTerms state={state} />
      ) : (
        <Shell key={state.user.id} state={state} />
      )}
      <Toasts />
      <ConfirmHost />
    </>
  )
}

function Shell({ state }: { state: AppState }) {
  const { data: brands, error, refetch } = useApi<Brand[]>('/brands')
  const [brandId, setBrandIdState] = useState(savedBrandId())

  if (!brands) {
    return (
      <div className="gate">
        <Pending error={error} retry={refetch} />
      </div>
    )
  }
  if (brands.length === 0) return <FirstBrand />

  const brand = brands.find((item) => item.id === brandId) ?? brands[0]
  const setBrandId = (id: number) => {
    saveBrandId(id)
    setBrandIdState(id)
  }

  return (
    <BrandContext value={{ brand, brands, state, setBrandId }}>
      <Layout />
    </BrandContext>
  )
}

const NAV: { to: string; label: string; icon: ReactNode; end?: boolean }[] = [
  { to: '/', label: '대시보드', icon: <LayoutDashboard size={18} />, end: true },
  { to: '/planner', label: '플래너', icon: <CalendarDays size={18} /> },
  { to: '/analytics', label: '분석', icon: <ChartNoAxesColumn size={18} /> },
  { to: '/competitors', label: '경쟁사', icon: <Target size={18} /> },
  { to: '/inbox', label: '인박스', icon: <Inbox size={18} /> },
  { to: '/links', label: '스마트 링크', icon: <Link2 size={18} /> },
  { to: '/reports', label: '리포트', icon: <FileText size={18} /> },
]

const NAV_SETUP: { to: string; label: string; icon: ReactNode }[] = [
  { to: '/connections', label: '계정 연결', icon: <Plug size={18} /> },
  { to: '/ai', label: 'AI · MCP', icon: <Sparkles size={18} /> },
  { to: '/settings', label: '설정', icon: <Settings size={18} /> },
]

function Layout() {
  const { brand, state } = useBrand()
  const location = useLocation()
  const [open, setOpen] = useState(false)
  const inbox = useApi<InboxList>(`/brands/${brand.id}/inbox?status=new&limit=1`, { refetchInterval: 60_000 })
  const newCount = inbox.data?.counts.new ?? 0

  useEffect(() => {
    setOpen(false)
    window.scrollTo(0, 0)
  }, [location.pathname])

  useEffect(() => {
    if (!open) return
    const close = (event: KeyboardEvent) => event.key === 'Escape' && setOpen(false)
    window.addEventListener('keydown', close)
    return () => window.removeEventListener('keydown', close)
  }, [open])

  return (
    <div className="shell">
      <header className="topbar">
        <button className="btn btn-ghost btn-icon" onClick={() => setOpen(true)} aria-label="메뉴 열기">
          <Menu size={20} />
        </button>
        <Logo />
      </header>
      {open && <div className="scrim" onClick={() => setOpen(false)} />}
      <aside className={`sidebar${open ? ' open' : ''}`} aria-label="주 메뉴">
        <div className="row between">
          <Logo demo={state.demo} />
          {open && (
            <button className="btn btn-ghost btn-icon btn-sm" onClick={() => setOpen(false)} aria-label="메뉴 닫기">
              <X size={18} />
            </button>
          )}
        </div>
        <BrandSwitch />
        <nav className="nav">
          {NAV.map((item) => (
            <NavLink key={item.to} to={item.to} end={item.end} className={({ isActive }) => `nav-link${isActive ? ' active' : ''}`}>
              {item.icon}
              {item.label}
              {item.to === '/inbox' && newCount > 0 && <span className="count">{newCount > 99 ? '99+' : newCount}</span>}
            </NavLink>
          ))}
          <div className="nav-section">관리</div>
          {NAV_SETUP.map((item) => (
            <NavLink key={item.to} to={item.to} className={({ isActive }) => `nav-link${isActive ? ' active' : ''}`}>
              {item.icon}
              {item.label}
            </NavLink>
          ))}
        </nav>
        <UserBox />
      </aside>
      <main className="main">
        <div className="page">
          <Routes>
            <Route path="/" element={<DashboardPage />} />
            <Route path="/planner" element={<PlannerPage />} />
            <Route path="/analytics" element={<AnalyticsPage />} />
            <Route path="/competitors" element={<CompetitorsPage />} />
            <Route path="/inbox" element={<InboxPage />} />
            <Route path="/links" element={<LinksPage />} />
            <Route path="/reports" element={<ReportsPage />} />
            <Route path="/reports/:id" element={<ReportViewPage />} />
            <Route path="/connections" element={<ConnectionsPage />} />
            <Route path="/ai" element={<AiPage />} />
            <Route path="/settings" element={<SettingsPage />} />
            {/* 소개 페이지의 '로그인'으로 들어와 로그인을 마친 뒤 */}
            <Route path="/login" element={<Navigate to="/" replace />} />
            <Route path="*" element={<Empty title="없는 화면입니다" action={<NavLink className="btn" to="/">대시보드로</NavLink>} />} />
          </Routes>
        </div>
      </main>
    </div>
  )
}

function Logo({ demo }: { demo?: boolean }) {
  return (
    <NavLink to="/" className="logo">
      <img src="/favicon.svg" width={26} height={26} alt="" />
      올림
      {demo && <small className="badge badge-demo">체험 모드</small>}
    </NavLink>
  )
}

function BrandSwitch() {
  const { brand, brands, setBrandId } = useBrand()
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const close = (event: MouseEvent) => {
      if (!ref.current?.contains(event.target as Node)) setOpen(false)
    }
    window.addEventListener('mousedown', close)
    return () => window.removeEventListener('mousedown', close)
  }, [open])

  return (
    <div className="brand-switch" ref={ref}>
      <button onClick={() => setOpen(!open)} aria-haspopup="menu" aria-expanded={open}>
        <span className="brand-dot" style={{ background: brand.color }} />
        <span className="grow">
          <span className="strong ellipsis" style={{ display: 'block' }}>{brand.name}</span>
          <span className="tiny muted">계정 {brand.accounts.length}개</span>
        </span>
        <ChevronsUpDown size={16} className="muted" />
      </button>
      {open && (
        <div className="brand-menu" role="menu">
          {brands.map((item) => (
            <button
              key={item.id}
              role="menuitem"
              className={`menu-item${item.id === brand.id ? ' on' : ''}`}
              onClick={() => {
                setBrandId(item.id)
                setOpen(false)
              }}
            >
              <span className="brand-dot" style={{ background: item.color }} />
              <span className="grow ellipsis">{item.name}</span>
            </button>
          ))}
          <div className="divider" style={{ margin: '6px 0' }} />
          <button
            role="menuitem"
            className="menu-item"
            onClick={() => {
              setOpen(false)
              navigate('/settings?new=brand')
            }}
          >
            <Plus size={16} /> 새 브랜드
          </button>
        </div>
      )}
    </div>
  )
}

const THEME_NEXT: Record<Theme, Theme> = { system: 'light', light: 'dark', dark: 'system' }
const THEME_LABEL: Record<Theme, string> = { system: '시스템 설정 따름', light: '밝은 화면', dark: '어두운 화면' }

function UserBox() {
  const { state } = useBrand()
  const client = useQueryClient()
  const [theme, setTheme] = useState<Theme>(savedTheme())
  const icon = theme === 'light' ? <Sun size={16} /> : theme === 'dark' ? <Moon size={16} /> : <Monitor size={16} />

  return (
    <div className="sidebar-foot">
      <div className="row" style={{ padding: '4px 10px' }}>
        <div className="grow">
          <div className="strong small ellipsis">{state.user?.name}</div>
          <div className="tiny muted ellipsis">{state.user?.email}</div>
        </div>
      </div>
      <div className="row">
        <button
          className="btn btn-ghost btn-sm grow"
          style={{ justifyContent: 'flex-start' }}
          onClick={() => {
            const next = THEME_NEXT[theme]
            applyTheme(next)
            setTheme(next)
          }}
          title="화면 테마 바꾸기"
        >
          {icon} {THEME_LABEL[theme]}
        </button>
        <button
          className="btn btn-ghost btn-icon btn-sm"
          title="로그아웃"
          aria-label="로그아웃"
          onClick={async () => {
            await request('POST', '/logout').catch(() => null)
            // 다음 사람에게 앞사람의 데이터가 보이지 않게 모두 지운다.
            client.clear()
            window.location.href = '/'
          }}
        >
          <LogOut size={16} />
        </button>
      </div>
    </div>
  )
}

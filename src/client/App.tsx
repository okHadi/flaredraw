import { Routes, Route, Navigate, useLocation } from 'react-router-dom'
import { useSession } from '@/client/lib/auth'
import { DrawingPage } from './pages/DrawingPage'
import { DashboardPage } from './pages/DashboardPage'
import { SettingsPage } from './pages/SettingsPage'
import { LoginPage } from './pages/LoginPage'
import { SharedDrawingPage } from './pages/SharedDrawingPage'
import { SetupPage } from './pages/SetupPage'
import { InvitePage } from './pages/InvitePage'
import { TeamPage } from './pages/TeamPage'
import { ConnectPage } from './pages/ConnectPage'
import { FullPageMessage } from './components/FullPageMessage'

function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const { data: session, isPending } = useSession()
  const { pathname, search } = useLocation()

  if (isPending) return <FullPageMessage>Loading...</FullPageMessage>

  if (!session) {
    return <Navigate to={`/login?next=${encodeURIComponent(pathname + search)}`} replace />
  }

  return <>{children}</>
}

export function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/setup" element={<SetupPage />} />
      <Route path="/invite/:token" element={<InvitePage />} />
      <Route path="/connect" element={<ConnectPage />} />
      <Route path="/s/:shareId" element={<SharedDrawingPage />} />
      <Route
        path="/"
        element={
          <ProtectedRoute>
            <DashboardPage />
          </ProtectedRoute>
        }
      />
      {/* Not protected: a board with a public link opens without an account */}
      <Route path="/draw/:id" element={<DrawingPage />} />
      <Route
        path="/team"
        element={
          <ProtectedRoute>
            <TeamPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/settings"
        element={
          <ProtectedRoute>
            <SettingsPage />
          </ProtectedRoute>
        }
      />
    </Routes>
  )
}

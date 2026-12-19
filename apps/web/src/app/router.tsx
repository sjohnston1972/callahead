import { lazy } from 'react'
import { Route, Routes } from 'react-router'
import { ExploreScreen } from '../features/explore/ExploreScreen'
import type { PlaceholderPageKey } from '../features/placeholders/PlaceholderScreen'
import { AppShell } from './AppShell'
import { NotFoundScreen } from './NotFoundScreen'

// Every route except Explore is lazy-loaded so the initial bundle stays small.
const WebsiteCheckScreen = lazy(() => import('../features/restaurant/WebsiteCheckScreen'))
const PlaceholderScreen = lazy(() => import('../features/placeholders/PlaceholderScreen'))

function LazyPlaceholder({ titleKey }: { titleKey: PlaceholderPageKey }) {
  return <PlaceholderScreen titleKey={titleKey} />
}

export function AppRoutes() {
  return (
    <Routes>
      <Route element={<AppShell />}>
        <Route index element={<ExploreScreen />} />
        <Route path="/restaurants/:id" element={<WebsiteCheckScreen />} />
        <Route path="/restaurants/:id/ask" element={<LazyPlaceholder titleKey="askTitle" />} />
        <Route path="/calls" element={<LazyPlaceholder titleKey="callsTitle" />} />
        <Route path="/calls/:id" element={<LazyPlaceholder titleKey="callSummaryTitle" />} />
        <Route path="/calls/:id/live" element={<LazyPlaceholder titleKey="liveCallTitle" />} />
        <Route path="/calls/:id/share" element={<LazyPlaceholder titleKey="shareReportTitle" />} />
        <Route path="/saved" element={<LazyPlaceholder titleKey="savedTitle" />} />
        <Route path="/preferences" element={<LazyPlaceholder titleKey="preferencesTitle" />} />
        <Route path="/sign-in" element={<LazyPlaceholder titleKey="signInTitle" />} />
        <Route path="/demo" element={<LazyPlaceholder titleKey="demoTitle" />} />
        <Route path="*" element={<NotFoundScreen />} />
      </Route>
    </Routes>
  )
}

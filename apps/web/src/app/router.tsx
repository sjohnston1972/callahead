import { lazy } from 'react'
import { Route, Routes } from 'react-router'
import { ExploreScreen } from '../features/explore/ExploreScreen'
import { AppShell } from './AppShell'
import { NotFoundScreen } from './NotFoundScreen'

// Every route except Explore is lazy-loaded so the initial bundle stays small.
const WebsiteCheckScreen = lazy(() => import('../features/restaurant/WebsiteCheckScreen'))
const AskRestaurantScreen = lazy(() => import('../features/ask/AskRestaurantScreen'))
const LiveCallScreen = lazy(() => import('../features/live/LiveCallScreen'))
const CallSummaryScreen = lazy(() => import('../features/summary/CallSummaryScreen'))
const ShareReportScreen = lazy(() => import('../features/sharing/ShareReportScreen'))
const CallsListScreen = lazy(() => import('../features/calls/CallsListScreen'))
const DemoScreen = lazy(() => import('../features/demo/DemoScreen'))
const PreferencesScreen = lazy(() => import('../features/account/PreferencesScreen'))
const SavedScreen = lazy(() => import('../features/account/SavedScreen'))
const SignInScreen = lazy(() => import('../features/account/SignInScreen'))

export function AppRoutes() {
  return (
    <Routes>
      <Route element={<AppShell />}>
        <Route index element={<ExploreScreen />} />
        <Route path="/restaurants/:id" element={<WebsiteCheckScreen />} />
        <Route path="/restaurants/:id/ask" element={<AskRestaurantScreen />} />
        <Route path="/calls" element={<CallsListScreen />} />
        <Route path="/calls/:id" element={<CallSummaryScreen />} />
        <Route path="/calls/:id/live" element={<LiveCallScreen />} />
        <Route path="/calls/:id/share" element={<ShareReportScreen />} />
        <Route path="/saved" element={<SavedScreen />} />
        <Route path="/preferences" element={<PreferencesScreen />} />
        <Route path="/sign-in" element={<SignInScreen />} />
        <Route path="/demo" element={<DemoScreen />} />
        <Route path="*" element={<NotFoundScreen />} />
      </Route>
    </Routes>
  )
}

import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { Layout } from "./components/Layout";
import { ErrorBoundary, Loading, ToastProvider } from "./components/ui";
import { AlertsPage } from "./pages/Alerts";
import { ActivityPage } from "./pages/Activity";
import { ChangePasswordPage, LoginPage, SetupPage } from "./pages/Auth";
import { CleanupPage } from "./pages/Cleanup";
import { CriticalDatesPage } from "./pages/CriticalDates";
import { DocumentsPage } from "./pages/Documents";
import { ImportExportPage } from "./pages/ImportExport";
import { LeaseTermsPage } from "./pages/LeaseTerms";
import { LocationsPage } from "./pages/Locations";
import { MonthlyReviewPage } from "./pages/MonthlyReview";
import { RentPage } from "./pages/Rent";
import { SettingsPage } from "./pages/Settings";
import { StorePage } from "./pages/Store";
import { TabPage } from "./pages/Tab";
import { UsersPage } from "./pages/Users";
import { SessionProvider, useSession } from "./session";

function Gate() {
  const { user, needsSetup, loading, meta } = useSession();
  if (loading) return <Loading />;
  if (needsSetup) return <SetupPage />;
  if (!user) return <LoginPage />;
  if (user.must_change_password) return <ChangePasswordPage forced />;
  if (!meta) return <Loading />;
  return (
    <BrowserRouter>
      <ErrorBoundary>
        <Layout>
          <Routes>
            <Route path="/" element={<AlertsPage />} />
            <Route path="/review" element={<MonthlyReviewPage />} />
            <Route path="/locations" element={<LocationsPage />} />
            <Route path="/stores/:storeId" element={<StorePage />} />
            <Route path="/lease-terms" element={<LeaseTermsPage />} />
            <Route path="/critical-dates" element={<CriticalDatesPage />} />
            <Route path="/rent" element={<RentPage />} />
            <Route path="/documents" element={<DocumentsPage />} />
            <Route path="/cleanup" element={<CleanupPage />} />
            <Route path="/tabs/:tab" element={<TabPage />} />
            <Route path="/import" element={<ImportExportPage />} />
            <Route path="/users" element={<UsersPage />} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="/activity" element={<ActivityPage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Layout>
      </ErrorBoundary>
    </BrowserRouter>
  );
}

export function App() {
  return (
    <ToastProvider>
      <SessionProvider>
        <Gate />
      </SessionProvider>
    </ToastProvider>
  );
}

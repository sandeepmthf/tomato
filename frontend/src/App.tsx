import { Navigate, Route, Routes } from 'react-router-dom';
import { Layout } from './components/Layout';
import { ProtectedRoute } from './auth/ProtectedRoute';
import { useAuth } from './auth/AuthContext';
import { LoginPage } from './pages/auth/LoginPage';
import { RegisterPage } from './pages/auth/RegisterPage';
import { RestaurantsPage } from './pages/customer/RestaurantsPage';
import { RestaurantDetailPage } from './pages/customer/RestaurantDetailPage';
import { CheckoutPage } from './pages/customer/CheckoutPage';
import { MyOrdersPage } from './pages/customer/MyOrdersPage';
import { TrackOrderPage } from './pages/customer/TrackOrderPage';
import { SupportPage } from './pages/customer/SupportPage';
import { RestaurantDashboardPage } from './pages/restaurant/RestaurantDashboardPage';
import { MenuManagerPage } from './pages/restaurant/MenuManagerPage';
import { RiderDashboardPage } from './pages/rider/RiderDashboardPage';
import { AdminDashboardPage } from './pages/admin/AdminDashboardPage';
import { AdminOrdersPage } from './pages/admin/AdminOrdersPage';
import { AdminDispatchPage } from './pages/admin/AdminDispatchPage';
import { AdminRidersPage } from './pages/admin/AdminRidersPage';
import { AdminRestaurantsPage } from './pages/admin/AdminRestaurantsPage';

function HomeRedirect() {
  const { isAuthenticated, user, homePathFor } = useAuth();
  if (!isAuthenticated || !user) {
    return <Navigate to="/login" replace />;
  }
  return <Navigate to={homePathFor(user.role)} replace />;
}

function PublicOnly({ children }: { children: React.ReactNode }) {
  const { isAuthenticated } = useAuth();
  if (isAuthenticated) {
    return <HomeRedirect />;
  }
  return <>{children}</>;
}

export default function App() {
  return (
    <Layout>
      <Routes>
        <Route path="/" element={<HomeRedirect />} />
        <Route
          path="/login"
          element={
            <PublicOnly>
              <LoginPage />
            </PublicOnly>
          }
        />
        <Route
          path="/register"
          element={
            <PublicOnly>
              <RegisterPage />
            </PublicOnly>
          }
        />

        {/* Customer */}
        <Route
          path="/restaurants"
          element={
            <ProtectedRoute roles={['CUSTOMER', 'ADMIN']}>
              <RestaurantsPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/restaurants/:id"
          element={
            <ProtectedRoute roles={['CUSTOMER', 'ADMIN']}>
              <RestaurantDetailPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/checkout"
          element={
            <ProtectedRoute roles={['CUSTOMER', 'ADMIN']}>
              <CheckoutPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/orders"
          element={
            <ProtectedRoute roles={['CUSTOMER']}>
              <MyOrdersPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/orders/:id/track"
          element={
            <ProtectedRoute roles={['CUSTOMER', 'RESTAURANT', 'RIDER', 'ADMIN']}>
              <TrackOrderPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/support"
          element={
            <ProtectedRoute roles={['CUSTOMER']}>
              <SupportPage />
            </ProtectedRoute>
          }
        />

        {/* Restaurant */}
        <Route
          path="/restaurant"
          element={
            <ProtectedRoute roles={['RESTAURANT']}>
              <RestaurantDashboardPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/restaurant/menu"
          element={
            <ProtectedRoute roles={['RESTAURANT']}>
              <MenuManagerPage />
            </ProtectedRoute>
          }
        />

        {/* Rider */}
        <Route
          path="/rider"
          element={
            <ProtectedRoute roles={['RIDER']}>
              <RiderDashboardPage />
            </ProtectedRoute>
          }
        />

        {/* Admin */}
        <Route
          path="/admin"
          element={
            <ProtectedRoute roles={['ADMIN']}>
              <AdminDashboardPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/orders"
          element={
            <ProtectedRoute roles={['ADMIN']}>
              <AdminOrdersPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/dispatch"
          element={
            <ProtectedRoute roles={['ADMIN']}>
              <AdminDispatchPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/riders"
          element={
            <ProtectedRoute roles={['ADMIN']}>
              <AdminRidersPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/restaurants"
          element={
            <ProtectedRoute roles={['ADMIN']}>
              <AdminRestaurantsPage />
            </ProtectedRoute>
          }
        />

        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Layout>
  );
}
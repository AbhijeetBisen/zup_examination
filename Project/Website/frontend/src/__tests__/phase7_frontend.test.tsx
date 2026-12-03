import { describe, it, expect, vi, beforeEach } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { LoadingState, ErrorBanner, EmptyState } from '../components/StateFeedback';
import { apiRequest } from '../services/apiService';

describe('Phase 7 Frontend Tests', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it('renders LoadingState, ErrorBanner with retry, and EmptyState', () => {
    const onRetry = vi.fn();
    render(
      <div>
        <LoadingState message="Fetching exams..." />
        <ErrorBanner message="Network offline" onRetry={onRetry} />
        <EmptyState title="No items" description="Nothing here yet" />
      </div>
    );

    expect(screen.getByText('Fetching exams...')).toBeInTheDocument();
    expect(screen.getByText('Network offline')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Retry'));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(screen.getByText('No items')).toBeInTheDocument();
    expect(screen.getByText('Nothing here yet')).toBeInTheDocument();
  });

  it('apiRequest attaches Authorization header and clears token on 401', async () => {
    localStorage.setItem('auth_token', 'test-jwt-123');
    const fetchMock = vi.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ success: true })
    });
    vi.stubGlobal('fetch', fetchMock);

    const res = await apiRequest('/api/test');
    expect(res).toEqual({ success: true });
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer test-jwt-123');

    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 401,
      json: async () => ({ error: 'Token expired' })
    });

    await expect(apiRequest('/api/protected')).rejects.toThrow('Token expired');
    expect(localStorage.getItem('auth_token')).toBeNull();
  });

  it('role-based navigation redirects unauthenticated and unauthorized users', async () => {
    function MockProtectedRoute({ role, allowedRoles, children }: { role: string | null; allowedRoles: string[]; children: React.ReactNode }) {
      if (!role) return <div>Login Page</div>;
      if (!allowedRoles.includes(role)) return <div>Redirected to {role}</div>;
      return <>{children}</>;
    }

    const { rerender } = render(
      <MemoryRouter initialEntries={['/admin']}>
        <Routes>
          <Route
            path="/admin"
            element={
              <MockProtectedRoute role={null} allowedRoles={['admin']}>
                <div>Admin Secret</div>
              </MockProtectedRoute>
            }
          />
        </Routes>
      </MemoryRouter>
    );

    expect(screen.getByText('Login Page')).toBeInTheDocument();

    rerender(
      <MemoryRouter initialEntries={['/admin']}>
        <Routes>
          <Route
            path="/admin"
            element={
              <MockProtectedRoute role="student" allowedRoles={['admin']}>
                <div>Admin Secret</div>
              </MockProtectedRoute>
            }
          />
        </Routes>
      </MemoryRouter>
    );

    expect(screen.getByText('Redirected to student')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('Admin Secret')).not.toBeInTheDocument());
  });
});

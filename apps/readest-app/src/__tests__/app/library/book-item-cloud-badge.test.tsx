// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { Book } from '@/types/book';
import BookItem from '@/app/library/components/BookItem';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: null }) }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (text: string) => text }));
vi.mock('@/hooks/useResponsiveSize', () => ({ useResponsiveSize: (size: number) => size }));
vi.mock('@/hooks/useMedianPageDurationSecs', () => ({ useMedianPageDurationSecs: () => null }));
vi.mock('@/components/BookCover', () => ({ default: () => null }));

const book: Book = {
  hash: 'local-book',
  title: 'Dune',
  author: 'Frank Herbert',
  format: 'EPUB',
  createdAt: 1,
  updatedAt: 1,
};

const props = {
  book,
  mode: 'grid' as const,
  coverFit: 'crop' as const,
  isSelectMode: false,
  bookSelected: false,
  transferProgress: null,
  handleBookUpload: vi.fn(),
  handleBookDownload: vi.fn(),
  showBookDetailsModal: vi.fn(),
  showTimeRemaining: false,
};

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

// The badge uploads to Readest Cloud; for a signed-out reader it opens sign-in.
describe('cloud badge of a book that is only on this device', () => {
  it('is offered to a signed-out reader', () => {
    render(<BookItem {...props} />);
    expect(screen.getByRole('button', { name: 'Upload Book' })).toBeTruthy();
  });

  it('is left out in a build without sign-in', () => {
    vi.stubEnv('NEXT_PUBLIC_DISABLE_SIGN_IN', 'true');
    render(<BookItem {...props} />);
    expect(screen.queryByRole('button', { name: 'Upload Book' })).toBeNull();
    expect(screen.getByText('Dune')).toBeTruthy();
  });
});

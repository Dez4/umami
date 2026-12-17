import { expect, test, vi } from 'vitest';
import { PixelPage } from './PixelPage';
import Page from './page';

const getPixel = vi.hoisted(() => vi.fn());
vi.mock('@/queries/prisma', () => ({ getPixel }));
vi.mock('./PixelPage', () => ({ PixelPage: () => null }));

const pixelId = 'efc22f65-a582-4955-a41c-83867717eb85';
const openPage = () => Page({ params: Promise.resolve({ pixelId }) });

test('resolves the route params and passes the requested pixel to the detail page', async () => {
  getPixel.mockResolvedValueOnce({ id: pixelId, deletedAt: null });
  expect(await openPage()).toEqual(<PixelPage pixelId={pixelId} />);
  expect(getPixel).toHaveBeenCalledWith(pixelId);
});

test('does not render a missing or deleted pixel', async () => {
  getPixel
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ id: pixelId, deletedAt: new Date() });
  expect(await openPage()).toBeNull();
  expect(await openPage()).toBeNull();
});

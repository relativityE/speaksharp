import { FOCUS_POINTS_DISCLOSURE, OPEN_MIC_DISCLOSURE, PROVIDER_DETAIL_HREF, PROVIDER_DETAIL_LABEL } from './reviewCopy';

/**
 * The review card's coaching disclosure links to what is shared with a third-party AI service. Open it in the
 * same tab because the signed-in app admits only one tab. The already-saved review remains available.
 */
export const CoachingDisclosure = ({ product }: { product?: string | null }) => (
  <>
    {product === 'focus_points' ? FOCUS_POINTS_DISCLOSURE : OPEN_MIC_DISCLOSURE}{' '}
    <a
      href={PROVIDER_DETAIL_HREF}
      rel="noopener noreferrer"
      className="underline underline-offset-2 hover:text-ink-text"
      data-testid="coaching-provider-detail-link"
    >
      {PROVIDER_DETAIL_LABEL}
    </a>
  </>
);

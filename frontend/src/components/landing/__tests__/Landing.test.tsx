import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import React from 'react';

import { LandingFooter } from '../LandingFooter';

// Mock the internal Link component if it exists or relies on react-router-dom
vi.mock('react-router-dom', async () => {
    const actual = await vi.importActual('react-router-dom');
    return {
        ...actual,
        Link: ({ children, to }: { children: React.ReactNode, to: string }) => <a href={to}>{children}</a>,
        useNavigate: () => vi.fn()
    };
});

// BenefitsSection, CTASection, FeaturesSection, HeroSection and HeroStatsDashboard belonged to the
// unrouted legacy Index/MainPage. The live signed-out homepage is PracticePage → LandingHero /
// LandingPricingSection / ClosingCTASection, covered by LandingG12.contract.test.tsx.
describe('Landing Page Components', () => {

    it('renders LandingFooter without crashing', () => {
        render(<LandingFooter />);
        // Usually renders a copyright signature or links
        expect(screen.getByText(/SpeakSharp|Copyright/i)).toBeDefined();
    });

});

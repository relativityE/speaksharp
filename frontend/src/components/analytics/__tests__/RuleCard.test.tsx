import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { RuleCard } from '../RuleCard';

describe('RuleCard', () => {
    // #44: the explanation named "clarity", which stopped driving the recommendation on 2026-12-23.
    it('"How we worked this out" names exactly the signals that can drive the recommendation', () => {
        render(<MemoryRouter><RuleCard sessionsUsed={4} driver="pace" wpm={171} fillersPerSession={1} fillersPerMin={1} clarity={90} pausesPerMin={5} /></MemoryRouter>);
        const card = screen.getByTestId('try-this-next');
        expect(card).toHaveTextContent('each delivery signal (pace, pauses and fillers)');
        expect(card).not.toHaveTextContent(/clarity/i);
    });
});

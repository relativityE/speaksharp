import React from 'react';
import { ArrowUp, ArrowDown, Minus } from 'lucide-react';
import { cn } from '@/lib/utils';

interface ProgressIndicatorProps {
    value: number;
    previousValue: number;
    label: string;
    unit?: string;
    inverse?: boolean; // For metrics where lower is better (e.g., filler words)
    decimals?: number;
    neutral?: boolean; // For metrics with a target range (pace, pauses): the change is shown without a good/bad colour
}

export const ProgressIndicator: React.FC<ProgressIndicatorProps> = ({
    value,
    previousValue,
    label,
    unit = '',
    inverse = false,
    neutral = false,
    decimals,
}) => {
    const delta = value - previousValue;
    // A change from zero has no percentage: "0.0%" would say nothing changed.
    const changeLabel = delta === 0 ? '0.0%'
        : previousValue === 0 ? `${delta > 0 ? 'up' : 'down'} from 0`
            : `${Math.abs((delta / previousValue) * 100).toFixed(1)}%`;

    // Determine if this is an improvement
    const isImprovement = !neutral && (inverse ? delta < 0 : delta > 0);
    const isRegression = !neutral && (inverse ? delta > 0 : delta < 0);

    const Icon = delta > 0 ? ArrowUp : delta < 0 ? ArrowDown : Minus;
    const colorClass = isImprovement
        ? 'text-status'
        : isRegression
            ? 'text-regression'
            : 'text-muted-foreground';

    return (
        <div className="flex items-center gap-2">
            <span className="text-sm font-medium">{label}:</span>
            <span className="text-lg font-bold">
                {decimals === undefined ? value : value.toFixed(decimals)}
                {unit}
            </span>
            <div className={cn('flex items-center gap-1 text-sm', colorClass)} data-testid="improvement-indicator">
                <Icon className="h-4 w-4" />
                <span>
                    {changeLabel}
                </span>
            </div>
        </div>
    );
};

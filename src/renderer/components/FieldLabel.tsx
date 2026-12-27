import React from 'react';

/** The one field label: a field that is not required says so. */
export const FieldLabel: React.FC<{ label: string; required?: boolean }> = ({
  label,
  required = false,
}) => (
  <span style={{ color: 'var(--text-muted)' }}>{required ? label : `${label} (optional)`}</span>
);

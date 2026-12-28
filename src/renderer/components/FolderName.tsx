import React from 'react';

/** A folder's name behind a folder icon, so it reads as a folder on disk. */
export const FolderName: React.FC<{ name: string; testId: string; className?: string }> = ({
  name,
  testId,
  className,
}) => (
  <p
    data-testid={testId}
    className={className}
    style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, margin: 0 }}
  >
    <svg
      data-testid="folder-icon"
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.2"
      strokeLinejoin="round"
      role="img"
      aria-label="Folder"
      style={{ flexShrink: 0 }}
    >
      <path d="M1.5 3.5h4.5l1.5 2h7v7.5h-13z" />
    </svg>
    <strong style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{name}</strong>
  </p>
);

"use client";

import { useState } from "react";

export function Widget() {
  const [count, setCount] = useState(0);
  return (
    <button type="button" data-testid="fixture-template-widget" onClick={() => setCount(count + 1)}>
      {count}
    </button>
  );
}

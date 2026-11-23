/// <reference types="vite/client" />

declare module '*.py?raw' {
  const content: string;
  export default content;
}

declare module '*.ps1?raw' {
  const content: string;
  export default content;
}

declare module '*.md?raw' {
  const content: string;
  export default content;
}

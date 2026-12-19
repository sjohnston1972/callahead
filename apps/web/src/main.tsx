// Placeholder page. Track W replaces this in milestone W1.
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

const root = document.getElementById('root')
if (!root) throw new Error('Missing #root element')

createRoot(root).render(
  <StrictMode>
    <main>
      <h1>CallAhead</h1>
      <p>In development.</p>
    </main>
  </StrictMode>,
)

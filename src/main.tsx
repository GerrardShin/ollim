import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { BrowserRouter } from 'react-router-dom'
import 'pretendard/dist/web/variable/pretendardvariable-dynamic-subset.css'
import './styles.css'
import { App } from './App.tsx'
import { ApiError } from './lib.ts'
import { applyTheme, savedTheme } from './theme.ts'

applyTheme(savedTheme())

const client = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      // 권한이나 입력 문제는 다시 요청해도 결과가 같으므로 연결 오류와 서버 오류만 다시 시도한다.
      retry: (count, error) => count < 2 && error instanceof ApiError && (error.status === 0 || error.status >= 500),
    },
  },
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={client}>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
)

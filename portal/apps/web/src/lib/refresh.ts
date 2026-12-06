// 화면을 다시 열거나 이 탭이 앞으로 올 때만 다시 읽는다. 고정 간격은 없다.
import { useCallback, useEffect, useRef } from 'react';

/** 매 렌더 새 함수여도, 효과에 넘기는 호출은 한 번만 만든다. */
export function useStableCall(fn: () => unknown): () => void {
  const ref = useRef(fn);
  ref.current = fn;
  return useCallback(() => {
    void ref.current();
  }, []);
}

export function useRefreshWhenVisible(refresh: () => void): void {
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    const onFocus = () => refresh();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onFocus);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onFocus);
    };
  }, [refresh]);
}

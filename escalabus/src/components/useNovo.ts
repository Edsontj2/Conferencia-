import { useEffect, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';

/** Abre o formulário de cadastro quando a página é aberta com ?novo=… (botão + do celular). */
export function useNovo(open: (value: string) => void) {
  const [params, setParams] = useSearchParams();
  const ref = useRef(open);
  ref.current = open;
  const v = params.get('novo');
  useEffect(() => {
    if (!v) return;
    ref.current(v);
    const next = new URLSearchParams(params);
    next.delete('novo');
    setParams(next, { replace: true });
  }, [v, params, setParams]);
}

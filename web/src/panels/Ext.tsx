import { ExternalLink } from 'lucide-react'
import type { ReactNode } from 'react'

export function Ext({ href, children }: { href: string | undefined; children: ReactNode }) {
  return href ? <a className="rv-link" href={href} target="_blank" rel="noopener noreferrer">{children}<ExternalLink size={10} aria-hidden /></a> : <span>{children}</span>
}

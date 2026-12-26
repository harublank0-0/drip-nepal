import { Head } from '@inertiajs/react'
import type { InertiaProps } from '~/types'
import { PageSeo } from '~/components/seo/page_seo'
import {
  LegalDocumentArticle,
  type LegalDocumentView,
} from '~/components/common/legal_document_article'

/*
 * `/legal/{documentSlug}` (docs/08 §2.2): the terms of use or the privacy
 * notice in its current version, server-rendered in the storefront layout.
 * In M1 both are drafts, marked as such; the final texts come with gate G4
 * (M7). The page title is the document's own.
 */
type Props = InertiaProps<{
  legal_document: LegalDocumentView
  seo: { canonical: string }
}>

export default function LegalDocument({ legal_document, seo }: Props) {
  return (
    <>
      <Head title={legal_document.title} />
      <PageSeo canonical={seo.canonical} noindex={false} />
      <LegalDocumentArticle view={legal_document} />
    </>
  )
}

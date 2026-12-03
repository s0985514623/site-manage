'use client'

import { useEffect, useRef, useState } from 'react'

import { Select } from '@/components/ui'

export type ProviderOption = { name: string; serviceTypes: string[] }

/** 這個供應商適用於該服務類型嗎？沒設定適用類型 = 全部適用 */
export function providerFitsType(p: ProviderOption, type: string): boolean {
  return p.serviceTypes.length === 0 || p.serviceTypes.includes(type)
}

/**
 * 供應商下拉選單，只列出適用於目前服務類型的供應商。
 *
 * - `type`：類型固定時直接給（轉維運表單每列就是一種類型）
 * - `typeField`：類型由同一張表單的另一個 <select> 決定時給它的 name，
 *   切換類型時選單跟著換
 *
 * 目前的值不在清單（或不適用於該類型）時仍列出來，存檔才不會被清掉。
 */
export function ProviderSelect({
  name,
  options,
  defaultValue = '',
  type,
  typeField,
}: {
  name: string
  options: ProviderOption[]
  defaultValue?: string
  type?: string
  typeField?: string
}) {
  const ref = useRef<HTMLSelectElement>(null)
  const [currentType, setCurrentType] = useState(type ?? '')

  useEffect(() => {
    if (!typeField) return
    const typeSelect = ref.current?.form?.elements.namedItem(typeField)
    if (!(typeSelect instanceof HTMLSelectElement)) return
    setCurrentType(typeSelect.value)
    const onChange = () => setCurrentType(typeSelect.value)
    typeSelect.addEventListener('change', onChange)
    return () => typeSelect.removeEventListener('change', onChange)
  }, [typeField])

  const visible = currentType ? options.filter((p) => providerFitsType(p, currentType)) : options
  const keepCurrent =
    defaultValue && !visible.some((p) => p.name === defaultValue) ? defaultValue : null
  const known = options.some((p) => p.name === defaultValue)

  return (
    <Select ref={ref} name={name} defaultValue={defaultValue}>
      <option value="">未指定</option>
      {visible.map((p) => (
        <option key={p.name} value={p.name}>
          {p.name}
        </option>
      ))}
      {keepCurrent && (
        <option value={keepCurrent}>
          {keepCurrent}
          {known ? '' : '（不在清單）'}
        </option>
      )}
    </Select>
  )
}

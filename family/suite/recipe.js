// Server-filtered approved recipe for shared display. Drafts, photos and credits stay out.

import {createRequire} from 'node:module'
import {readFileSync} from 'node:fs'
import {safeRecipeId} from './nav.js'

const require=createRequire(import.meta.url)
const MealChoices=require('../../meal-choices.js')
const cookbook=JSON.parse(readFileSync(new URL('../../recipes-preview.json',import.meta.url),'utf8'))

function recipesFor(publications){
  return [...cookbook,...(publications?publications.list():[])]
}

function lineText(item){
  if(typeof item==='string')return item.trim()
  if(item&&typeof item.text==='string')return item.text.trim()
  return ''
}

export function approvedRecipe({id,publications}){
  const recipeId=safeRecipeId(id)
  if(!recipeId)return {error:'invalid-recipe'}
  if(recipeId.startsWith('local-'))return {error:'draft-denied'}
  const recipe=recipesFor(publications).find(row=>row.id===recipeId)
  if(!recipe)return {error:'removed'}
  if(!MealChoices.ready(recipe)||typeof recipe.title!=='string'||!recipe.title.trim())
    return {error:'unavailable'}
  const ingredients=(Array.isArray(recipe.ingredients)?recipe.ingredients:[]).map(lineText).filter(Boolean).slice(0,80)
  const directions=(Array.isArray(recipe.instructions)?recipe.instructions:[]).map(lineText).filter(Boolean).slice(0,80)
  const serves=Number.isFinite(recipe.servings)?Math.max(1,Math.round(recipe.servings)):null
  return {recipe:{
    contractVersion:1,
    id:recipe.id,
    title:recipe.title.trim().slice(0,120),
    serves,
    ingredients,
    directions,
    readOnly:true
  }}
}

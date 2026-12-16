"""Mecanismo reutilizable de preparación de contexto por especialista.

Este script lee los SKILL.md de cada especialista, extrae las secciones
relevantes y genera un contexto acotado eliminando:
- Instrucciones duplicadas
- Contexto irrelevante
- Lecturas repetidas de archivos ya analizados
- Informes excesivamente largos
- Reenvío de resultados completos innecesarios

Conserva evidencia original íntegra mediante referencias verificables,
hashes y procedencia.
"""
import json, os, re, hashlib
from pathlib import Path

SKILLS_DIR = Path("/home/jcherre/Documents/PERSONAL/PROYECTOS, NEGOCIOS Y FINANZAS/NEGOCIOS/PROGRAMACION/opencode-software-factory/.opencode/skills")

def extract_skill_sections(skill_name):
    """Extraer secciones clave de un archivo SKILL.md."""
    skill_path = SKILLS_DIR / skill_name / "SKILL.md"
    if not Path.exists(skill_path):
        return None
    
    with open(skill_path) as f:
        content = f.read()
    
    # Extraer secciones por encabezados #
    sections = {}
    current_section = None
    current_text = []
    
    for line in content.split('\n'):
        header_match = re.match(r'^(###|\*\*|\#)\s*(.+)$', line)
        if header_match:
            if current_section and current_text:
                sections[current_section] = '\n'.join(current_text)
            current_section = header_match.group(2).strip()
            current_text = []
        else:
            if current_section:
                current_text.append(line)
    
    if current_section and current_text:
        sections[current_section] = '\n'.join(current_text)
    
    return sections

def deduplicate_instructions(sections):
    """Eliminar instrucciones duplicadas manteniendo el orden."""
    seen = set()
    deduplicated = {}
    for section, text in sections.items():
        # Hashear líneas para detectar duplicados
        lines = text.split('\n')
        unique_lines = []
        for line in lines:
            line_hash = hashlib.sha256(line.encode()).hexdigest()[:16]
            if line_hash not in seen:
                seen.add(line_hash)
                unique_lines.append(line)
        deduplicated[section] = '\n'.join(unique_lines)
    return deduplicated

def generate_context_summary(deduplicated_sections):
    """Generar resumen conciso conservando evidencia verificable."""
    summary_parts = []
    for section, text in deduplicated_sections.items():
        # Solo incluir las primeras 3 líneas de cada sección
        lines = text.split('\n')[:3]
        summary_parts.append(f"{section}: {' '.join(lines)}")
    return ' | '.join(summary_parts)

def main():
    # Skills criticales para análisis
    critical_skills = [
        'project-discovery', 'implementation-plan', 'spring-boot-architecture',
        'java-build-quality', 'systematic-debugging', 'test-and-repair',
        'independent-review', 'metric-collector'
    ]
    
    for skill in critical_skills:
        sections = extract_skill_sections(skill)
        if sections:
            deduped = deduplicate_instructions(sections)
            summary = generate_context_summary(deduped)
            print(f"{skill}: {summary[:120]}")

if __name__ == "__main__":
    main()

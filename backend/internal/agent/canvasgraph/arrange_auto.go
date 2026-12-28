package canvasgraph

import "slices"

// autoPositions 只读选区内的连线，列内保留 layoutPositions 排好的绝对坐标顺序。
// 每列的起点由前一列最宽的节点决定，纵向按每个节点的实际高度累加。
func autoPositions(g *Graph, items []slot, origin Point, gap Gap) map[string]Point {
	// 相同节点的坐标一致，按坐标排序后仍可能与其他节点交错，按编号去重。
	seen := make(map[string]bool, len(items))
	items = slices.DeleteFunc(items, func(it slot) bool {
		if seen[it.id] {
			return true
		}
		seen[it.id] = true
		return false
	})
	depth := dependencyDepths(g, items)
	columns := make([][]slot, len(items))
	for i, it := range items {
		columns[depth[i]] = append(columns[depth[i]], it)
	}
	out := make(map[string]Point, len(items))
	x := origin.X
	for _, col := range columns {
		if len(col) == 0 {
			continue
		}
		width, y := 0.0, origin.Y
		for _, it := range col {
			out[it.id] = Point{X: x, Y: y}
			width = max(width, it.w)
			y += it.h + gap.Y
		}
		x += width + gap.X
	}
	return out
}

// dependencyDepths 按逆后序计算最长路径。遇环只跳过指向已落列节点的回边，
// 保留环到后续节点的依赖。重复边重复取 max 不会改变结果。
func dependencyDepths(g *Graph, items []slot) []int {
	index := make(map[string]int, len(items))
	for i, it := range items {
		index[it.id] = i
	}
	next := make([][]int, len(items))
	for _, edge := range g.Edges {
		from, okFrom := index[edge.Source()]
		to, okTo := index[edge.Target()]
		if okFrom && okTo && from != to {
			next[from] = append(next[from], to)
		}
	}
	depth := make([]int, len(items))
	done := make([]bool, len(items))
	for _, i := range dependencyOrder(next) {
		done[i] = true
		for _, to := range next[i] {
			if !done[to] {
				depth[to] = max(depth[to], depth[i]+1)
			}
		}
	}
	return depth
}

// dependencyOrder 先访问位置靠前的节点和分支，避免连线存储顺序影响环的展开方向。
func dependencyOrder(next [][]int) []int {
	seen := make([]bool, len(next))
	order := make([]int, 0, len(next))
	var visit func(int)
	visit = func(i int) {
		if seen[i] {
			return
		}
		seen[i] = true
		slices.Sort(next[i])
		for _, to := range next[i] {
			visit(to)
		}
		order = append(order, i)
	}
	for i := range next {
		visit(i)
	}
	slices.Reverse(order)
	return order
}

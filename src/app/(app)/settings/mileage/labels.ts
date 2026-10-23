// Language: TypeScript — vehicle type labels shared by the mileage rates page (server) and the
// rate editor (client). Kept in a plain module: constants exported from a "use client" file
// are not readable in Server Components.
export const VEHICLE_LABELS = { car: "Car", van: "Van", motorcycle: "Motorcycle", bicycle: "Bicycle", other: "Other" } as const;
export type VehicleType = keyof typeof VEHICLE_LABELS;

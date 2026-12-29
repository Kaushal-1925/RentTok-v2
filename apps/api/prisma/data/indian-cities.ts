/**
 * Curated Indian city reference data used by the development seed (and available to future
 * location pickers). City/state names are stored as free-text on listings; this file is the
 * canonical suggestion list, not a database table.
 */
export interface IndianCity {
  name: string;
  district: string;
  state: string;
  latitude: number;
  longitude: number;
  postalCode: string;
  locality: string;
  landmark: string;
}

export const INDIAN_CITIES: readonly IndianCity[] = [
  { name: 'Bengaluru', district: 'Bengaluru Urban', state: 'Karnataka', latitude: 12.9716, longitude: 77.5946, postalCode: '560001', locality: 'MG Road', landmark: 'Near Trinity Metro Station' },
  { name: 'Mysuru', district: 'Mysuru', state: 'Karnataka', latitude: 12.2958, longitude: 76.6394, postalCode: '570001', locality: 'Vijayanagar', landmark: 'Near Vijayanagar Circle' },
  { name: 'Mangaluru', district: 'Dakshina Kannada', state: 'Karnataka', latitude: 12.9141, longitude: 74.856, postalCode: '575001', locality: 'Kadri', landmark: 'Near Kadri Park' },
  { name: 'Mumbai', district: 'Mumbai Suburban', state: 'Maharashtra', latitude: 19.076, longitude: 72.8777, postalCode: '400001', locality: 'Andheri East', landmark: 'Near Andheri Metro Station' },
  { name: 'Pune', district: 'Pune', state: 'Maharashtra', latitude: 18.5204, longitude: 73.8567, postalCode: '411001', locality: 'Kothrud', landmark: 'Near Kothrud Depot' },
  { name: 'Nagpur', district: 'Nagpur', state: 'Maharashtra', latitude: 21.1458, longitude: 79.0882, postalCode: '440001', locality: 'Dharampeth', landmark: 'Near Zero Mile Square' },
  { name: 'New Delhi', district: 'New Delhi', state: 'Delhi', latitude: 28.6139, longitude: 77.209, postalCode: '110001', locality: 'Karol Bagh', landmark: 'Near Karol Bagh Metro Station' },
  { name: 'Gurugram', district: 'Gurugram', state: 'Haryana', latitude: 28.4595, longitude: 77.0266, postalCode: '122001', locality: 'Sector 29', landmark: 'Near Leisure Valley Park' },
  { name: 'Hyderabad', district: 'Hyderabad', state: 'Telangana', latitude: 17.385, longitude: 78.4867, postalCode: '500001', locality: 'Gachibowli', landmark: 'Near IIIT Junction' },
  { name: 'Chennai', district: 'Chennai', state: 'Tamil Nadu', latitude: 13.0827, longitude: 80.2707, postalCode: '600001', locality: 'Velachery', landmark: 'Near Velachery MRTS Station' },
  { name: 'Coimbatore', district: 'Coimbatore', state: 'Tamil Nadu', latitude: 11.0168, longitude: 76.9558, postalCode: '641001', locality: 'Peelamedu', landmark: 'Near PSG Tech' },
  { name: 'Kolkata', district: 'Kolkata', state: 'West Bengal', latitude: 22.5726, longitude: 88.3639, postalCode: '700001', locality: 'Salt Lake', landmark: 'Near Sector V Metro' },
  { name: 'Ahmedabad', district: 'Ahmedabad', state: 'Gujarat', latitude: 23.0225, longitude: 72.5714, postalCode: '380001', locality: 'Satellite', landmark: 'Near ISRO Colony' },
  { name: 'Surat', district: 'Surat', state: 'Gujarat', latitude: 21.1702, longitude: 72.8311, postalCode: '395001', locality: 'Adajan', landmark: 'Near Adajan Gam' },
  { name: 'Jaipur', district: 'Jaipur', state: 'Rajasthan', latitude: 26.9124, longitude: 75.7873, postalCode: '302001', locality: 'Malviya Nagar', landmark: 'Near Gaurav Tower' },
  { name: 'Noida', district: 'Gautam Buddha Nagar', state: 'Uttar Pradesh', latitude: 28.5355, longitude: 77.391, postalCode: '201301', locality: 'Sector 62', landmark: 'Near Sector 62 Metro Station' },
  { name: 'Lucknow', district: 'Lucknow', state: 'Uttar Pradesh', latitude: 26.8467, longitude: 80.9462, postalCode: '226001', locality: 'Gomti Nagar', landmark: 'Near Gomti Riverfront Park' },
  { name: 'Kochi', district: 'Ernakulam', state: 'Kerala', latitude: 9.9312, longitude: 76.2673, postalCode: '682001', locality: 'Kakkanad', landmark: 'Near Infopark Phase 1' },
  { name: 'Indore', district: 'Indore', state: 'Madhya Pradesh', latitude: 22.7196, longitude: 75.8577, postalCode: '452001', locality: 'Vijay Nagar', landmark: 'Near C21 Mall' },
  { name: 'Bhubaneswar', district: 'Khordha', state: 'Odisha', latitude: 20.2961, longitude: 85.8245, postalCode: '751001', locality: 'Patia', landmark: 'Near KIIT Square' },
  { name: 'Guwahati', district: 'Kamrup Metropolitan', state: 'Assam', latitude: 26.1445, longitude: 91.7362, postalCode: '781001', locality: 'Beltola', landmark: 'Near Beltola Tiniali' },
  { name: 'Chandigarh', district: 'Chandigarh', state: 'Chandigarh', latitude: 30.7333, longitude: 76.7794, postalCode: '160001', locality: 'Sector 22', landmark: 'Near Sector 22 Market' },
];
